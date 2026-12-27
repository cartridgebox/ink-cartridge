import {
  KeyRuleContainer,
  componentName,
  finalizeBoundKeyboard,
  pushKeyEntries,
} from "../providers/helpers.js";
import {
  BaseBoundKeyEntry,
  KeyHandler,
  BaseSequenceBinding,
  PageBoundKeyEntry,
  PageSequenceBinding,
  PageSequenceOptions,
} from "../types/binding.js";
import { ModalMissCallback } from "../types/modal.js";
import {
  AllowModalOptions,
  BoundKeyboardOptions,
  FocusRef,
  ModalMissOptions,
  PenetrationOptions,
  SequenceOptions,
  StopOptions,
} from "../types/options.js";
import { ElementKeyboard, PageKeyboardLayer } from "../types/page-layer.js";
import { FocusTarget } from "../types/focus.js";
import EngineState from "./EngineState.js";
import LayerManager from "./LayerManager.js";

/** Development-only warning; production builds stay silent. */
function warnInDev(message: string): void {
  if (process.env.NODE_ENV !== "production") {
    console.warn(message);
  }
}

/**
 * A focus target plus the identity it was registered under, so a binding
 * cleanup can release exactly the reference it took.
 */
type FocusAttachment = {
  target: FocusTarget;
  id: string;
  group: string | undefined;
};

/**
 * Resolves keyboard bindings against the current owner's layer: key
 * bindings, penetration, stop barriers, modal allow-lists, and multi-key
 * sequences.
 */
export default class BindingService<TComponent = unknown> {
  constructor(
    private state: EngineState<TComponent>,
    private layers: LayerManager<TComponent>,
  ) {}

  /** Split a `focusId` option into the id and group it resolves under. */
  private focusIdentity(
    focusId: string | FocusRef,
  ): { id: string; group: string | undefined } {
    return typeof focusId === "string"
      ? { id: focusId, group: undefined }
      : { id: focusId.focusId, group: focusId.group };
  }

  /**
   * Resolve the focus target a binding attaches to, creating it on first use.
   * Returns the target plus its identity, so the cleanup can release it.
   *
   * Call this only where the registration is committed — creating the target
   * here also auto-activates and announces it, so a call that throws before
   * the entry is pushed would strand a focused target with no cleanup.
   */
  private attachFocusTarget(
    layer: PageKeyboardLayer | ElementKeyboard,
    focusId: string | FocusRef,
  ): FocusAttachment {
    const { id, group } = this.focusIdentity(focusId);
    return {
      target: this.layers.getOrCreateFocusTarget(layer, id, group),
      id,
      group,
    };
  }

  /**
   * Build a releaser for one focus reference — see `releaseFocusWhenEmpty`
   * on the engine.
   *
   * Idempotent by construction, not defensively: `once`/`times` unbind from
   * inside the handler and the caller's cleanup still runs afterwards, so a
   * single reference would otherwise be released twice and take a second,
   * still-live holder's reference with it.
   */
  private focusReleaser(
    layer: PageKeyboardLayer | ElementKeyboard,
    focus: FocusAttachment | undefined,
  ): (() => void) | undefined {
    if (!focus) return undefined;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.layers.releaseFocus(layer, focus.target, focus.id, focus.group);
    };
  }

  /**
   * Wrap a cleanup so the focus reference is released after the entry is
   * removed — a target is only empty once its rule is gone.
   */
  private withFocusRelease(
    layer: PageKeyboardLayer | ElementKeyboard,
    focus: FocusAttachment | undefined,
    cleanup: () => void,
  ): () => void {
    const release = this.focusReleaser(layer, focus);
    if (!release) return cleanup;
    return () => {
      cleanup();
      release();
    };
  }

  private getKeyboardInCurrentContext(
    owner: string | TComponent,
    elementId?: string,
  ) {
    let layer: PageKeyboardLayer | ElementKeyboard;
    if (typeof owner === "string" && elementId) {
      layer = this.layers.getLayer(owner, elementId);
    } else if (typeof owner !== "string" && !elementId) {
      layer = this.layers.getLayer(owner);
    } else {
      const topComponent = this.layers.getTopPage();

      if (!topComponent) {
        throw new Error(
          `
          [keyboard-engine] getKeyboardInCurrentContext(): No Page currently exists, but a Layer does. You must provide an elementId, or register it
  		`,
        );
      }

      layer = this.layers.getLayer(topComponent);
    }
    return layer;
  }

  /**
   * Bind one or more keys to a handler on the current owner's layer.
   *
   * Supports three calling conventions:
   * 1. `boundKeyboard(keys, handler, options?)` — explicit keys and callback
   * 2. `boundKeyboard(keys, actionId, options?)` — explicit keys, shortcut
   *    action by id (resolved to its stored callback at registration time)
   * 3. `boundKeyboard(actionId, options?)` — uses the action's preset keys
   *
   * With a `focusId` option the binding is stored on that focus target
   * (created lazily) instead of the layer-level bucket. Bindings are also
   * checked against registered global keys: binding a key already declared
   * in `globalKeys` marks it as overridden on the layer — unless the
   * global entry has `cover: false`, which throws.
   *
   * @example
   * ```ts
   * engine.defineShortcutAction([
   *   { actionId: 'submit', action: handleSubmit, keys: ['ctrl+enter'] },
   * ]);
   * engine.boundKeyboard('submit');          // uses preset keys
   * engine.boundKeyboard('f5', 'submit');    // overrides keys locally
   * ```
   *
   * @returns An unbind function.
   * @throws If no current owner exists, the action id is not registered,
   *         `times < 1`, `observer` without `times`, or a `cover: false`
   *         global key conflict.
   */
  boundKeyboard(
    keysOrActionId: string | string[],
    handlerOrOptions: KeyHandler | string | BoundKeyboardOptions,
    maybeOptions?: BoundKeyboardOptions,
  ): () => void {
    const createBoundKeyEntry = (
      keys: string[],
      handler: KeyHandler | string,
    ): BaseBoundKeyEntry | PageBoundKeyEntry => {
      if (typeof handler === "string") {
        const entry = this.state.shortcutOperationsRef.get(handler);
        if (!entry) {
          throw new Error(
            `[keyboard-engine] The shortcut key you used does not exist with ID ${handler}`,
          );
        }
        return { keys, handler: entry.action, actionId: handler };
      }
      return { keys, handler };
    };

    // Validate the binding against registered global keys and return the key
    // names it overrides. Pure: the overrides are applied by the caller only
    // once the entry is built, so a throw (unknown actionId, or a cover: false
    // conflict) can no longer leave a stray override that suppresses the
    // global key for good.
    const collectGlobalKeyOverrides = (
      keys: string[],
      owner: TComponent | string,
      bindingContext: string,
    ): string[] => {
      const overrides: string[] = [];
      for (const gk of this.state.globalKeysRef) {
        const gkKeys = Array.isArray(gk.key) ? gk.key : [gk.key];
        const matchingKeys = gkKeys.filter((k) => keys.includes(k));
        if (matchingKeys.length === 0) continue;

        const isOverlayOwner = typeof owner === "string";
        const cat = gk.category;
        let inCategory = false;

        if (!isOverlayOwner) {
          if (cat === undefined || cat === "*") {
            inCategory = true;
          } else if (Array.isArray(cat)) {
            inCategory = cat.includes(owner);
          }
          if (!inCategory) continue;
        }

        const cover = gk.cover ?? true;
        const affectOverlay = gk.affectLayer ?? false;

        if (isOverlayOwner) {
          if (!affectOverlay) continue;
          if (!cover) {
            throw new Error(
              `[keyboard-engine] Overlay "${owner}" ` +
                `attempted to bind "${matchingKeys[0]}" via ${bindingContext}, ` +
                `but this key is already declared in globalKeys with cover: false, so overriding is not allowed.`,
            );
          }
        } else {
          if (affectOverlay) continue;
          if (!cover) {
            const ownerName = componentName(owner);
            throw new Error(
              `[keyboard-engine] Component "${ownerName}" ` +
                `attempted to bind "${matchingKeys[0]}" via ${bindingContext}, ` +
                `but this key is already declared in globalKeys with cover: false, so overriding is not allowed.`,
            );
          }
        }

        overrides.push(...matchingKeys);
      }
      return overrides;
    };

    if (
      typeof keysOrActionId === "string" &&
      typeof handlerOrOptions !== "function" &&
      typeof handlerOrOptions !== "string"
    ) {
      const actionId = keysOrActionId;
      const options = handlerOrOptions;
      const entry = this.state.shortcutOperationsRef.get(actionId);
      if (!entry) {
        throw new Error(
          `[keyboard-engine] Action "${actionId}" is not registered.`,
        );
      }
      if (!entry.keys || entry.keys.length === 0) {
        throw new Error(
          `[keyboard-engine] Action "${actionId}" does not have predefined keys. Please register with keys field or call boundKeyboard with explicit keys.`,
        );
      }
      return this.boundKeyboard(entry.keys, actionId, options);
    }

    const keys = Array.isArray(keysOrActionId)
      ? keysOrActionId
      : [keysOrActionId];
    const handler = handlerOrOptions as KeyHandler | string;
    const options = maybeOptions;

    const owner = this.layers.getCurrentOwner();
    if (!owner) {
      throw new Error(
        "[keyboard-engine] boundKeyboard() must be called inside a screen component or overlay. There is currently no active screen.",
      );
    }

    if (options?.times !== undefined && options.times < 1) {
      throw new Error(
        "[keyboard-engine] boundKeyboard() times option must be >= 1.",
      );
    }

    if (options?.times === undefined && options?.observer) {
      throw new Error(
        "[keyboard-engine] boundKeyboard() observer option requires times option to be set.",
      );
    }

    const layer = this.getKeyboardInCurrentContext(owner, options?.elementId);
    if (options?.focusId) {
      const fid = options.focusId;

      const overrides = collectGlobalKeyOverrides(keys, owner, `focusId="${fid}"`);

      const entry = createBoundKeyEntry(keys, handler);
      entry.when = options?.when;
      entry.mode = options?.mode;
      // A focused binding on a page is matched with the same
      // `shouldSkipOnlyLayer` predicate as a page-level one, so the flag has
      // to be stored here too or the option silently does nothing. Element
      // layers never carry it, exactly like the non-focus branch below.
      // (The assertion is safe: `PageBoundKeyEntry` only adds this optional
      // flag to `BaseBoundKeyEntry`.)
      if (!("associatedLayer" in layer)) {
        (entry as PageBoundKeyEntry).stopsWorkingAfterLayerAppearing =
          options?.stopsWorkingAfterLayerAppearing;
      }

      // Attach and hold only once the entry is certain to be pushed: the two
      // calls above can throw, and a throw returns no cleanup that could
      // release the reference — or remove the target they created.
      const focus = this.attachFocusTarget(layer, fid);
      this.layers.holdFocus(focus.target);
      focus.target.bindings.push(entry);
      for (const k of overrides) layer.globalKeyOverrides.add(k);

      // The releaser goes into `finalizeBoundKeyboard` instead of wrapping its
      // return value: a `once` binding consumes itself from inside the
      // handler, and that path has to release the reference too.
      return finalizeBoundKeyboard(
        focus.target.bindings,
        focus.target.actionKeysMap,
        layer,
        entry,
        handler,
        keys,
        options,
        this.focusReleaser(layer, focus),
      );
    }

    const overrides = collectGlobalKeyOverrides(keys, owner, "boundKeyboard");

    const entry = createBoundKeyEntry(keys, handler);
    entry.when = options?.when;
    entry.mode = options?.mode;

    if ("associatedLayer" in layer) {
      layer.bindings.push(entry);
    } else {
      (entry as PageBoundKeyEntry).stopsWorkingAfterLayerAppearing =
        options?.stopsWorkingAfterLayerAppearing;
      layer.bindings.push(entry);
    }
    for (const k of overrides) layer.globalKeyOverrides.add(k);

    return finalizeBoundKeyboard(
      layer.bindings,
      layer.actionKeysMap,
      layer,
      entry,
      handler,
      keys,
      options,
    );
  }

  penetration(keys: string[], options?: PenetrationOptions): () => void {
    const owner = this.layers.getCurrentOwner();
    if (!owner) {
      throw new Error(
        "[keyboard-engine] penetration() must be called inside a screen component or overlay.",
      );
    }
    const layer = this.getKeyboardInCurrentContext(owner, options?.elementId);
    const compiledWhen = options?.when;

    const focus = options?.focusId
      ? this.attachFocusTarget(layer, options.focusId)
      : undefined;
    const container: KeyRuleContainer = focus?.target ?? layer;

    const cleanup = pushKeyEntries(container, "penetrationKeys", keys, (key) => ({
      key,
      when: compiledWhen,
    }));
    if (focus) this.layers.holdFocus(focus.target);

    return this.withFocusRelease(layer, focus, cleanup);
  }

  stop(keys: string[], options?: StopOptions): () => void {
    const owner = this.layers.getCurrentOwner();
    if (!owner) {
      throw new Error(
        "[keyboard-engine] stop() must be called inside a screen component or overlay.",
      );
    }
    const layer = this.getKeyboardInCurrentContext(owner, options?.elementId);

    let effectiveKeys: string[] = keys;
    if (options?.stopAction) {
      // Read the target's map without creating it: the loop below throws on an
      // unknown action, and a throw returns no cleanup — an auto-activated
      // empty target would then outlive the call.
      const ref = options.focusId
        ? this.focusIdentity(options.focusId)
        : undefined;
      const map = ref
        ? this.layers.readFocusTarget(layer, ref.id, ref.group)?.actionKeysMap
        : layer.actionKeysMap;
      const merged: string[] = [];
      const ownerName = componentName(owner);
      for (const actionId of keys) {
        const boundKeys = map?.get(actionId);
        if (!boundKeys) {
          throw new Error(
            `[keyboard-engine] stop(["${actionId}"], { stopAction: true }) on "${ownerName}": ` +
              `action "${actionId}" is not registered or has no keys bound. ` +
              `Register it with defineShortcutAction() and bind it with boundKeyboard() first.`,
          );
        }
        for (const k of boundKeys) {
          if (!merged.includes(k)) merged.push(k);
        }
      }
      effectiveKeys = merged;
    }

    const compiledWhen = options?.when;
    const focus = options?.focusId
      ? this.attachFocusTarget(layer, options.focusId)
      : undefined;
    const container: KeyRuleContainer = focus?.target ?? layer;

    const cleanup = pushKeyEntries(container, "stoppedKeys", effectiveKeys, (key) => ({
      key,
      when: compiledWhen,
    }));
    if (focus) this.layers.holdFocus(focus.target);

    return this.withFocusRelease(layer, focus, cleanup);
  }

  /**
   * Allow keys through the modal barrier.
   *
   * Only a modal-layer element has an allow list: the modal processor is its
   * only reader (`processors/modal.ts`). Called on a page, on a regular layer
   * element, or without an element id, the call is a no-op with a development
   * warning instead of throwing — or of registering rules nothing would read.
   */
  allowModal(keys: string[], options?: AllowModalOptions): () => void {
    const owner = this.layers.getCurrentOwner();
    const modalLayerId =
      typeof owner === "string" &&
      this.state.synchronizedData.modalLayers.some(
        (modal) => modal.layerId === owner,
      )
        ? owner
        : null;

    if (modalLayerId === null || !options?.elementId) {
      warnInDev(
        "[keyboard-engine] allowModal() has no effect outside a modal layer element; the call is a no-op.",
      );
      return () => {};
    }

    const layer = this.layers.getLayer(modalLayerId, options.elementId);
    const focus = options.focusId
      ? this.attachFocusTarget(layer, options.focusId)
      : undefined;
    const container: KeyRuleContainer = focus?.target ?? layer;

    const cleanup = pushKeyEntries(container, "allowedKeys", keys, (key) => ({
      key,
      when: options.when,
    }));
    if (focus) this.layers.holdFocus(focus.target);

    return this.withFocusRelease(layer, focus, cleanup);
  }

  boundSequence(
    keysOrActionId: string[] | string,
    handlerOrOptions?: KeyHandler | string | SequenceOptions,
    maybeOptions?: SequenceOptions,
  ): () => void {
    if (typeof keysOrActionId !== "string" && typeof handlerOrOptions === "string") {
      const actionId = handlerOrOptions
      const options = maybeOptions
      const entry = this.state.sequenceOperationsRef.get(actionId)
      if (!entry) {
        throw new Error(
          `[keyboard-engine] boundSequence(${JSON.stringify(keysOrActionId)}, ${actionId}, ${options ? JSON.stringify(options) : "undefined"}): Sequence action "${actionId}" is not registered.`,
        );
      }

      const mergedOptions: SequenceOptions = {
        ...(entry.timeout === undefined ? {} : { timeout: entry.timeout }),
        ...options
      }

      // Because this overload branch does not depend on the preset keys of the action, 
      // we do not need to check whether their preset keys exist or their lengths.

      return this.boundSequence(keysOrActionId, entry.action, mergedOptions)
    }

    if (
      typeof keysOrActionId === "string" &&
      (typeof handlerOrOptions === "undefined" ||
        typeof handlerOrOptions === "object")
    ) {
      const actionId = keysOrActionId;
      const options = handlerOrOptions as SequenceOptions | undefined;
      const entry = this.state.sequenceOperationsRef.get(actionId);
      if (!entry) {
        throw new Error(
          `[keyboard-engine] boundSequence(${JSON.stringify(keysOrActionId)}, ${actionId}, ${options ? JSON.stringify(options) : "undefined"}): Sequence action "${actionId}" is not registered.`,
        );
      }
      if (!entry.keys || entry.keys.length === 0) {
        throw new Error(
          `[keyboard-engine] Sequence action "${actionId}" does not have predefined keys. Please register with a keys field or call boundSequence with explicit keys.`,
        );
      }
      const mergedOptions: SequenceOptions = {
        ...(entry.timeout !== undefined ? { timeout: entry.timeout } : {}),
        ...options,
      };
      return this.boundSequence(entry.keys, entry.action, mergedOptions);
    }

    const keys = Array.isArray(keysOrActionId)
      ? keysOrActionId
      : [keysOrActionId];
    const handler = handlerOrOptions as KeyHandler;
    const options = maybeOptions;

    const owner = this.layers.getCurrentOwner();
    if (!owner) {
      throw new Error(
        "[keyboard-engine] boundSequence() must be called inside a screen component or overlay.",
      );
    }
    if (keys.length < 2) {
      throw new Error(
        "[keyboard-engine] boundSequence() requires at least 2 keys in the sequence.",
      );
    }

    const isOverlayOwner = typeof owner === "string";
    const firstKey = keys[0];
    const ownerName = componentName(owner);
    const error =
      `[keyboard-engine] ${isOverlayOwner ? `Overlay "${ownerName}"` : `Component "${ownerName}"`} ` +
      `attempted to bind sequence [${keys.join(", ")}] via boundSequence, ` +
      `but the first key "${firstKey}" is already declared in globalSequence ` +
      `with cover: false, so overriding is not allowed.`;

    for (const gs of this.state.globalSequencesRef) {
      if (gs.cover === false && gs.keys[0] === firstKey) {
        if (isOverlayOwner) {
          if (gs.affectLayer) {
            throw new Error(error);
          } else {
            continue;
          }
        } else {
          const cat = gs.category;
          if (gs.affectLayer) {
            continue;
          }
          if (cat === undefined || cat === "*") {
            throw new Error(error);
          } else {
            if (!Array.isArray(cat) || cat.includes(owner)) {
              throw new Error(error);
            }
          }
        }
      }
    }

    const layer = this.getKeyboardInCurrentContext(owner, options?.elementId);

    // A focusId on a sequence binding must create the focus target (and
    // auto-activate it when it is the layer's first) — otherwise the
    // sequence's focus filtering never matches: currentFocusIds stays empty
    // and focusSet/focusCurrent cannot resolve the id. boundKeyboard already
    // does this via attachFocusTarget; sequences only referenced the id.
    const focus = options?.focusId
      ? this.attachFocusTarget(layer, options.focusId)
      : undefined;

    let binding: BaseSequenceBinding | PageSequenceBinding;

    if ("associatedLayer" in layer) {
      binding = {
        keys,
        handler,
        timeout: options?.timeout,
        options,
        when: options?.when,
      };
      const existing = layer.sequences.get(firstKey) || [];
      existing.push(binding);
      layer.sequences.set(firstKey, existing);
    } else {
      // stopsWorkingAfterLayerAppearing is runtime-determined; safe cast.
      const pageBinding: PageSequenceBinding = {
        keys,
        handler,
        timeout: options?.timeout,
        options: options as PageSequenceOptions | undefined,
        when: options?.when,
      };
      binding = pageBinding;
      const existing = layer.sequences.get(firstKey) || [];
      existing.push(pageBinding);
      layer.sequences.set(firstKey, existing);
    }

    if (focus) this.layers.holdFocus(focus.target);

    return this.withFocusRelease(layer, focus, () => {
      const arr = layer.sequences.get(firstKey);
      if (arr) {
        const idx = arr.indexOf(binding);
        if (idx !== -1) arr.splice(idx, 1);
        if (arr.length === 0) layer.sequences.delete(firstKey);
      }
    });
  }

  /**
   * Subscribe to unhandled key presses inside a modal.
   *
   * When a modal is active, the modal processor consumes every key event —
   * but some keys match no binding, sequence, or navigation rule on the
   * modal layer. This listener fires for those "misses" so the modal can
   * react to unknown keys (e.g. show a "key not bound" hint). The callback
   * receives `{ miss: false }` when the key was handled, or
   * `{ miss: true, key, input, eventNames }` when nothing consumed it.
   *
   * Sets `onMiss` / `onMissOptions` on the modal layer's element keyboard;
   * the modal processor invokes the callback during each key evaluation.
   * With `monitorWhen: true`, a key matching a binding whose `when()`
   * returns `false` counts as a miss (default: counted as handled); with
   * `monitorFocusMismatch: true`, a key matching a binding on a
   * non-active focus target counts as a miss.
   *
   * @returns An unsubscribe function.
   * @throws If not called on a modal layer (element keyboard).
   */
  useModalMissListener(
    cb: ModalMissCallback,
    options?: ModalMissOptions,
  ): () => void {
    const owner = this.layers.getCurrentOwner();
    if (typeof owner !== "string") return () => {};

    const keyboard = this.getKeyboardInCurrentContext(
      owner,
      options?.elementId,
    );
    const isLayer = "associatedLayer" in keyboard;

    if (isLayer) {
      keyboard.missListener = {
        onMiss: cb,
        onMissOptions: options ?? {},
      };
    } else {
      throw new Error(
        `
			[keyboard-engine] useModalMissListener(): It cannot be used outside of a layer.
			While you can call this method within a layer,
			it will not take effect; it only becomes truly active when the modalLayer appears.
			`,
      );
    }

    return () => {
      if (keyboard.missListener.onMiss === cb) {
        keyboard.missListener = { onMiss: null, onMissOptions: null };
      }
    };
  }
}
