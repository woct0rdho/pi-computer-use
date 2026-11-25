import type { MouseButton } from "./contract.ts";
import type { OutlineNode } from "./outline.ts";
import { toFiniteNumber } from "./platform/coerce.ts";

export type ActionTarget = { ref: string } | { x: number; y: number } | { focus: { x: number; y: number } };

export interface EngineAction {
    action: "press" | "click" | "setText" | "typeText" | "keypress" | "scroll" | "drag";
    ref?: string;
    x?: number;
    y?: number;
    text?: string;
    keys?: string[];
    scrollX?: number;
    scrollY?: number;
    path?: Array<{ x: number; y: number }>;
    button?: MouseButton;
    clickCount?: number;
}

export type PreparedAction =
    | { action: "press" | "click"; target: ActionTarget; params: { button?: MouseButton; clickCount?: number }; establishesFocus: boolean; usesCurrentFocus: false; needsForeground: boolean }
    | { action: "setText"; target: ActionTarget; params: { text: string }; establishesFocus: false; usesCurrentFocus: false; needsForeground: false }
    | { action: "typeText"; target: ActionTarget; params: { text: string }; establishesFocus: false; usesCurrentFocus: boolean; needsForeground: false }
    | { action: "keypress"; target: ActionTarget; params: { keys: string[] }; establishesFocus: false; usesCurrentFocus: boolean; needsForeground: false }
    | { action: "scroll"; target: ActionTarget; params: { scrollX: number; scrollY: number }; establishesFocus: false; usesCurrentFocus: false; needsForeground: false }
    | { action: "drag"; target: ActionTarget; params: { path: Array<{ x: number; y: number }> }; establishesFocus: false; usesCurrentFocus: false; needsForeground: false };

export interface ActionState {
    currentFocus: boolean;
}

export interface ActionEnvironment {
    headless: boolean;
    image?: { width: number; height: number };
    node(ref: string): OutlineNode;
    center(node: OutlineNode): { x: number; y: number };
    validatePoint(x: number, y: number, label?: string): void;
}

function mouseButton(value: unknown): MouseButton {
    return value === "right" || value === "middle" ? value : "left";
}

function clickCount(value: unknown, fallback = 1): number {
    return Math.max(1, Math.min(3, Math.round(toFiniteNumber(value, fallback))));
}

function scrollDelta(value: unknown): number {
    return Math.max(-10_000, Math.min(10_000, Math.round(toFiniteNumber(value, 0))));
}

const KEY_ALIASES: Record<string, string> = {
    alt_l: "Alt",
    alt_r: "Alt",
    cmd: "Win",
    control: "Control",
    control_l: "Control",
    control_r: "Control",
    ctrl: "Control",
    del: "Delete",
    down: "Down",
    esc: "Escape",
    left: "Left",
    meta: "Win",
    option: "Alt",
    page_down: "PageDown",
    page_up: "PageUp",
    return: "Enter",
    right: "Right",
    shift_l: "Shift",
    shift_r: "Shift",
    spacebar: "Space",
    super: "Win",
    up: "Up",
    win: "Win",
};

function canonicalKey(value: string): string {
    const key = value.trim();
    if (!key) return "";
    const normalized = key.toLowerCase().replace(/[\s-]+/g, "_");
    return KEY_ALIASES[normalized] ?? key;
}

export function parseKeyChord(value: string): string[] {
    const trimmed = value.trim();
    if (!trimmed) throw new Error("press_key.key must not be empty.");
    const parts = trimmed.includes("+") ? trimmed.split("+") : [trimmed];
    const keys = parts.map(canonicalKey).filter(Boolean);
    if (keys.length === 0) throw new Error("press_key.key must contain at least one key.");
    return keys;
}

function keys(value: unknown): string[] {
    if (!Array.isArray(value) || value.length === 0) throw new Error("keypress.keys must contain at least one key.");
    const normalized = value.map((key) => canonicalKey(String(key))).filter(Boolean);
    if (normalized.length === 0) throw new Error("keypress.keys must contain at least one key.");
    return normalized;
}

function path(value: EngineAction["path"], env: ActionEnvironment): Array<{ x: number; y: number }> {
    if (!Array.isArray(value) || value.length < 2) throw new Error("drag.path must contain at least two points.");
    return value.map((point, index) => {
        const x = toFiniteNumber(point?.x, NaN);
        const y = toFiniteNumber(point?.y, NaN);
        env.validatePoint(x, y, `Drag point ${index + 1}`);
        return { x, y };
    });
}

function nativeTarget(action: EngineAction, operation: PreparedAction["action"], env: ActionEnvironment): ActionTarget {
    if (action.ref?.trim()) {
        const node = env.node(action.ref.trim());
        const semanticClick = operation === "click" || operation === "press";
        if (semanticClick && node.isTextInput) {
            const point = env.center(node);
            env.validatePoint(point.x, point.y);
            return point;
        }
        if (node.wireRef && !node.pictureOnly && (!semanticClick || node.canPress || node.canFocus || node.canSetValue)) {
            return { ref: node.wireRef };
        }
        const point = env.center(node);
        env.validatePoint(point.x, point.y);
        return point;
    }
    const x = toFiniteNumber(action.x, NaN);
    const y = toFiniteNumber(action.y, NaN);
    if (Number.isFinite(x) && Number.isFinite(y)) {
        env.validatePoint(x, y);
        return { x, y };
    }
    if (operation === "drag" && action.path?.length) return path(action.path, env)[0];
    throw new Error(`${operation} requires either ref or both x and y.`);
}

function focusedTarget(env: ActionEnvironment): ActionTarget {
    // Native keyboard delivery only uses the focus marker, not this point.
    return { focus: { x: env.image ? Math.floor(env.image.width / 2) : 0, y: env.image ? Math.floor(env.image.height / 2) : 0 } };
}

function containsEditable(node: OutlineNode): boolean {
    if (node.canSetValue || node.role.toLowerCase().includes("text")) return true;
    return node.children.some(containsEditable);
}

export function prepareAction(action: EngineAction, state: ActionState, env: ActionEnvironment): PreparedAction {
    const operation = action.action;
    const usesCurrentFocus = !env.headless && state.currentFocus && !action.ref && (operation === "typeText" || operation === "keypress");
    const target = usesCurrentFocus ? focusedTarget(env) : nativeTarget(action, operation, env);
    const establishesFocus = !env.headless && Boolean(action.ref) && (operation === "click" || operation === "press") && containsEditable(env.node(action.ref!));
    const needsForeground = !env.headless && (operation === "click" || operation === "press") && "x" in target;

    switch (operation) {
        case "press":
        case "click": return { action: operation, target, params: { button: mouseButton(action.button), clickCount: clickCount(action.clickCount) }, establishesFocus, usesCurrentFocus: false, needsForeground };
        case "setText": return { action: operation, target, params: { text: action.text ?? "" }, establishesFocus: false, usesCurrentFocus: false, needsForeground: false };
        case "typeText": return { action: operation, target, params: { text: action.text ?? "" }, establishesFocus: false, usesCurrentFocus, needsForeground: false };
        case "keypress": return { action: operation, target, params: { keys: keys(action.keys) }, establishesFocus: false, usesCurrentFocus, needsForeground: false };
        case "scroll": return { action: operation, target, params: { scrollX: scrollDelta(action.scrollX), scrollY: scrollDelta(action.scrollY) }, establishesFocus: false, usesCurrentFocus: false, needsForeground: false };
        case "drag": return { action: operation, target, params: { path: path(action.path, env) }, establishesFocus: false, usesCurrentFocus: false, needsForeground: false };
    }
}

export function preparedEstablishesFocus(action: PreparedAction): boolean {
    return action.establishesFocus || (action.action === "click" && "x" in action.target);
}

export function canRetryInForeground(action: PreparedAction, outcome: "worked" | "didnt" | "unknown", headless: boolean): boolean {
    return !headless && outcome === "didnt" && (action.action === "typeText" || action.action === "keypress");
}

export function outcomeAfterCheck(current: "worked" | "didnt" | "unknown", check: "verified" | "preexisting" | "failed"): "worked" | "didnt" | "unknown" {
    if (check === "verified") return "worked";
    if (check === "failed") return "didnt";
    return current;
}

export function outcomeAfterObservedValues(
    current: "worked" | "didnt" | "unknown",
    actions: EngineAction[],
    valueForRef: (ref: string) => string | undefined,
): "worked" | "didnt" | "unknown" {
    if (actions.length === 0 || actions.some((action) => action.action !== "setText" || !action.ref)) return current;
    const matches = actions.every((action) => valueForRef(action.ref!) === (action.text ?? ""));
    return matches ? "worked" : current;
}
