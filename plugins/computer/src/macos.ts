/** What the macOS backend runs and how it reads the answers: built-in tools only (screencapture, osascript, pbcopy). */

export const SCREENCAPTURE = "/usr/sbin/screencapture";
export const OSASCRIPT = "/usr/bin/osascript";
export const PBCOPY = "/usr/bin/pbcopy";
export const PBPASTE = "/usr/bin/pbpaste";
export const SIPS = "/usr/bin/sips";

export type Permission = "accessibility" | "screen" | "automation";

const PANES: Record<Permission, string> = {
  accessibility:
    "System Settings > Privacy & Security > Accessibility: turn on the terminal app that runs SyPi",
  screen:
    "System Settings > Privacy & Security > Screen & System Audio Recording (called Screen Recording before macOS 15): turn on the terminal app that runs SyPi",
  automation:
    "System Settings > Privacy & Security > Automation: allow the terminal app that runs SyPi to control System Events",
};
const WHAT: Record<Permission, string> = {
  accessibility:
    "Accessibility permission is missing, so SyPi cannot send input or read the accessibility tree",
  screen: "Screen Recording permission is missing, so the screen cannot be captured",
  automation: "Automation permission for System Events is missing",
};

/** The message for a missing permission; it names the System Settings pane to open. */
export const permissionMessage = (permission: Permission): string =>
  `${WHAT[permission]}. Open ${PANES[permission]}, then quit and reopen that app and retry.`;

/** Which permission a failed program's output says is missing, if any. */
export function permissionProblem(output: string): Permission | undefined {
  if (/AX_DENIED|-25211|-1719|assistive access/iu.test(output)) return "accessibility";
  if (/-1743|not authorized to send apple events/iu.test(output)) return "automation";
  if (/could not create image from (?:display|rect)|screen ?recording/iu.test(output))
    return "screen";
  return undefined;
}

export interface Display {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly main: boolean;
}
export interface Window {
  readonly id: number;
  readonly app: string;
  readonly pid: number;
  readonly title: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const MAX_WINDOWS = 150;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const num = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.round(value) : 0;
const str = (value: unknown, max: number): string =>
  typeof value === "string" ? value.slice(0, max) : "";

export const LIST_SCRIPT = `ObjC.import("CoreGraphics");ObjC.import("AppKit");
const s=$.NSScreen.screens;const out={displays:[],windows:[]};
const mh=s.objectAtIndex(0).frame.size.height;
for(let i=0;i<s.count;i++){const f=s.objectAtIndex(i).frame;out.displays.push({id:i+1,x:f.origin.x,y:mh-f.origin.y-f.size.height,width:f.size.width,height:f.size.height,main:i===0});}
const w=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(17,0)));
for(const e of w){if(e.kCGWindowLayer!==0)continue;const b=e.kCGWindowBounds||{};out.windows.push({id:e.kCGWindowNumber,app:e.kCGWindowOwnerName||"",pid:e.kCGWindowOwnerPID,title:e.kCGWindowName||"",x:b.X,y:b.Y,width:b.Width,height:b.Height});}
JSON.stringify(out);`;

/** Reads what `LIST_SCRIPT` printed: displays, and on-screen normal windows (front to back, bounded). */
export function parseList(stdout: string): { displays: Display[]; windows: Window[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    throw new Error("The window list was not readable.");
  }
  if (!isRecord(raw) || !Array.isArray(raw["displays"]) || !Array.isArray(raw["windows"]))
    throw new Error("The window list was not readable.");
  const displays = raw["displays"].filter(isRecord).map((d) => ({
    id: num(d["id"]),
    x: num(d["x"]),
    y: num(d["y"]),
    width: num(d["width"]),
    height: num(d["height"]),
    main: d["main"] === true,
  }));
  const windows = raw["windows"]
    .filter(isRecord)
    .slice(0, MAX_WINDOWS)
    .map((w) => ({
      id: num(w["id"]),
      app: str(w["app"], 80),
      pid: num(w["pid"]),
      title: str(w["title"], 120),
      x: num(w["x"]),
      y: num(w["y"]),
      width: num(w["width"]),
      height: num(w["height"]),
    }))
    .filter((w) => w.width > 1 && w.height > 1);
  return { displays, windows };
}

/** Without Screen Recording macOS hides every other app's window titles (and pictures show only wallpaper); the list is the one signal. */
export const looksDenied = (windows: readonly Window[]): boolean =>
  windows.length >= 2 && windows.every((w) => w.title === "");

/** The list as lines the model reads. */
export function renderList(list: { displays: Display[]; windows: Window[] }): string {
  const lines = ["Displays (x,y is the top-left in points; the main display is 1):"];
  for (const d of list.displays)
    lines.push(
      `- display ${d.id}${d.main ? " (main)" : ""}: ${d.width}x${d.height} at ${d.x},${d.y}`,
    );
  lines.push("Windows, front to back:");
  for (const w of list.windows)
    lines.push(
      `- window ${w.id}: ${w.app}${w.title === "" ? "" : ` "${w.title}"`} ${w.width}x${w.height} at ${w.x},${w.y}`,
    );
  if (looksDenied(list.windows))
    lines.push(
      `Note: no window has a title, which means Screen Recording is not granted. ${permissionMessage("screen")}`,
    );
  return lines.join("\n");
}

/** The screencapture arguments for one picture. */
export type Target =
  | { readonly kind: "display"; readonly display: number }
  | { readonly kind: "window"; readonly windowId: number }
  | {
      readonly kind: "region";
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    };

export function captureArgv(target: Target, file: string, cursor: boolean): string[] {
  const where =
    target.kind === "display"
      ? ["-D", String(target.display)]
      : target.kind === "window"
        ? ["-l", String(target.windowId), "-o"]
        : ["-R", `${target.x},${target.y},${target.width},${target.height}`];
  return [SCREENCAPTURE, "-x", ...(cursor ? ["-C"] : []), ...where, "-t", "png", file];
}

// ---- input -----------------------------------------------------------------------------------

export type Action =
  | {
      readonly type: "click" | "double_click" | "right_click";
      readonly x: number;
      readonly y: number;
    }
  | {
      readonly type: "drag";
      readonly x: number;
      readonly y: number;
      readonly toX: number;
      readonly toY: number;
    }
  | {
      readonly type: "scroll";
      readonly x?: number;
      readonly y?: number;
      readonly deltaX: number;
      readonly deltaY: number;
    }
  | { readonly type: "type"; readonly text: string }
  | { readonly type: "key"; readonly keys: string }
  | { readonly type: "clipboard_write"; readonly text: string }
  | { readonly type: "wait"; readonly ms: number };

// Plain numbers: JXA hands the CoreGraphics enum constants over as strings.
const AX_PRELUDE = `ObjC.import("ApplicationServices");ObjC.import("CoreGraphics");ObjC.import("Foundation");
if(!$.AXIsProcessTrusted())throw new Error("AX_DENIED");
const post=e=>$.CGEventPost(0,e);const pt=(x,y)=>$.CGPointMake(x,y);
const nap=s=>$.NSThread.sleepForTimeInterval(s);
const mouse=(t,x,y,b,n)=>{const e=$.CGEventCreateMouseEvent(null,t,pt(x,y),b);if(n)$.CGEventSetIntegerValueField(e,1,n);post(e);};`;

const CODES: Readonly<Record<string, number>> = {
  return: 36,
  enter: 76,
  tab: 48,
  space: 49,
  delete: 51,
  backspace: 51,
  escape: 53,
  esc: 53,
  forwarddelete: 117,
  left: 123,
  right: 124,
  down: 125,
  up: 126,
  home: 115,
  end: 119,
  pageup: 116,
  pagedown: 121,
  f1: 122,
  f2: 120,
  f3: 99,
  f4: 118,
  f5: 96,
  f6: 97,
  f7: 98,
  f8: 100,
  f9: 101,
  f10: 109,
  f11: 103,
  f12: 111,
};
const MODIFIERS: Readonly<Record<string, string>> = {
  cmd: "command down",
  command: "command down",
  ctrl: "control down",
  control: "control down",
  alt: "option down",
  option: "option down",
  opt: "option down",
  shift: "shift down",
};

export interface Combo {
  /** A single character to type, or a key code for a named key. */
  readonly key: string | number;
  readonly using: readonly string[];
}

/** `cmd+shift+4`, `ctrl+alt+left`, `return`: the key and its modifiers; throws on anything unknown. */
export function parseCombo(spec: string): Combo {
  const parts = spec
    .toLowerCase()
    .split("+")
    .map((part) => part.trim());
  const key = parts.pop() ?? "";
  const using: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIERS[part];
    if (!modifier) throw new Error(`Unknown modifier "${part}" in "${spec}".`);
    if (!using.includes(modifier)) using.push(modifier);
  }
  const code = CODES[key];
  if (code !== undefined) return { key: code, using };
  if (key === "plus") return { key: "+", using };
  if (/^\P{C}$/u.test(key)) return { key, using };
  throw new Error(`Unknown key "${key}" in "${spec}".`);
}

const lit = (value: unknown): string => JSON.stringify(value);

/** The JXA that performs one pointer or keyboard action. Values are JSON literals, never spliced as code. */
export function inputScript(action: Action): string | undefined {
  switch (action.type) {
    case "click":
    case "double_click":
    case "right_click": {
      const right = action.type === "right_click";
      const count = action.type === "double_click" ? 2 : 1;
      return `${AX_PRELUDE}
const x=${lit(action.x)},y=${lit(action.y)};mouse(5,x,y,0);nap(0.03);
for(let n=1;n<=${count};n++){mouse(${right ? 3 : 1},x,y,${right ? 1 : 0},n);nap(0.02);mouse(${right ? 4 : 2},x,y,${right ? 1 : 0},n);nap(0.03);}
"ok";`;
    }
    case "drag":
      return `${AX_PRELUDE}
const a=[${lit(action.x)},${lit(action.y)}],b=[${lit(action.toX)},${lit(action.toY)}];
mouse(5,a[0],a[1],0);nap(0.05);mouse(1,a[0],a[1],0,1);nap(0.05);
for(let i=1;i<=15;i++){mouse(6,a[0]+(b[0]-a[0])*i/15,a[1]+(b[1]-a[1])*i/15,0);nap(0.015);}
mouse(2,b[0],b[1],0,1);"ok";`;
    case "scroll":
      return `${AX_PRELUDE}
${action.x !== undefined && action.y !== undefined ? `mouse(5,${lit(action.x)},${lit(action.y)},0);nap(0.03);` : ""}
post($.CGEventCreateScrollWheelEvent2(null,1,2,${lit(-action.deltaY)},${lit(-action.deltaX)},0));"ok";`;
    case "type":
      return `${AX_PRELUDE}
Application("System Events").keystroke(${lit(action.text)});"ok";`;
    case "key": {
      const combo = parseCombo(action.keys);
      const using = combo.using.length > 0 ? `,{using:${lit(combo.using)}}` : "";
      return `${AX_PRELUDE}
const se=Application("System Events");se.${typeof combo.key === "number" ? "keyCode" : "keystroke"}(${lit(combo.key)}${using});"ok";`;
    }
    default:
      return undefined;
  }
}

// ---- accessibility tree ----------------------------------------------------------------------

export interface TreeNode {
  role?: string;
  name?: string;
  value?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  children?: TreeNode[];
  /** The script stopped here: more children exist below. */
  more?: boolean;
}

/** The JXA that reads the tree of the front app, or of `app` by name, within `depth` and `nodes`. */
export function treeScript(app: string | undefined, depth: number, nodes: number): string {
  return `ObjC.import("ApplicationServices");
if(!$.AXIsProcessTrusted())throw new Error("AX_DENIED");
const se=Application("System Events");const D=${lit(depth)},N=${lit(nodes)};let count=0;
const procs=${app === undefined ? "se.processes.whose({frontmost:true})()" : `se.processes.whose({name:${lit(app)}})()`};
if(procs.length===0)throw new Error("NO_APP");
const get=(f)=>{try{const v=f();return v===null||v===undefined?undefined:v}catch(e){return undefined}};
const clip=(v)=>{if(v===undefined)return undefined;const t=String(v);return t.length>80?t.slice(0,80):t};
function walk(el,d){count++;const o={};const r=get(()=>el.role());if(r)o.role=String(r).replace(/^AX/,"");
const nm=clip(get(()=>el.name()))||clip(get(()=>el.description()));if(nm)o.name=nm;
const v=clip(get(()=>el.value()));if(v)o.value=v;
const p=get(()=>el.position()),s=get(()=>el.size());if(p&&s){o.x=p[0];o.y=p[1];o.w=s[0];o.h=s[1];}
const kids=get(()=>el.uiElements())||[];
if(kids.length>0){if(d>=D){o.more=true}else{o.children=[];for(const k of kids){if(count>=N){o.more=true;break}o.children.push(walk(k,d+1));}}}
return o;}
const proc=procs[0];const root={role:"Application",name:String(proc.name())};
root.children=[];for(const k of (get(()=>proc.uiElements())||[])){if(count>=N){root.more=true;break}root.children.push(walk(k,1));}
JSON.stringify(root);`;
}

/** Reads what `treeScript` printed. */
export function parseTree(stdout: string): TreeNode {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    throw new Error("The accessibility tree was not readable.");
  }
  if (!isRecord(raw)) throw new Error("The accessibility tree was not readable.");
  return raw;
}

export interface TreeLimits {
  readonly depth: number;
  readonly nodes: number;
  readonly chars: number;
}

/**
 * The tree as indented lines, cut at `depth`, `nodes` and `chars`. The script bounds its own walk, but
 * what it printed is untrusted, so the same limits apply again here and say when they cut.
 */
export function renderTree(
  root: TreeNode,
  limits: TreeLimits,
): { text: string; truncated: boolean } {
  const lines: string[] = [];
  let used = 0;
  let count = 0;
  let truncated = false;
  const walk = (node: TreeNode, depth: number): boolean => {
    if (count >= limits.nodes) return ((truncated = true), false);
    const bounds = node.w === undefined ? "" : ` @${node.x},${node.y} ${node.w}x${node.h}`;
    const line = `${"  ".repeat(depth)}${node.role ?? "?"}${node.name ? ` "${node.name.replaceAll("\n", " ")}"` : ""}${node.value ? ` =${JSON.stringify(node.value)}` : ""}${bounds}${node.more ? " [more below]" : ""}`;
    if (used + line.length + 1 > limits.chars) return ((truncated = true), false);
    used += line.length + 1;
    count++;
    lines.push(line);
    if (node.more) truncated = true;
    for (const child of node.children ?? []) {
      if (depth >= limits.depth) return ((truncated = true), true);
      if (!walk(child, depth + 1)) return false;
    }
    return true;
  };
  walk(root, 0);
  if (truncated)
    lines.push(
      `[truncated at ${limits.depth} levels, ${limits.nodes} nodes, ${limits.chars} characters; ask for a narrower app or larger limits]`,
    );
  return { text: lines.join("\n"), truncated };
}
