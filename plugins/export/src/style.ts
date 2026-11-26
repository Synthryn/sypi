/** The exported page's stylesheet: light by default, dark under prefers-color-scheme; no fonts or files fetched. */
export const STYLE = `
:root{color-scheme:light dark;--bg:#f7f7f5;--card:#fff;--ink:#1c1c1e;--sub:#6b6b70;--line:#e3e3df;--accent:#c2410c;--code:#f3f3f0;--user:#eef2ff;
--kw:#a626a4;--str:#0f7b3a;--num:#b45309;--com:#8a8a90;--add:#e6f6ea;--addi:#1a7f37;--del:#fde8e8;--deli:#b42318;--hunk:#0b57d0}
@media (prefers-color-scheme:dark){:root{--bg:#161618;--card:#202023;--ink:#ececee;--sub:#9b9ba1;--line:#323236;--accent:#fb923c;--code:#18181b;--user:#26283a;
--kw:#d291e4;--str:#7fd49a;--num:#f0b46e;--com:#7d7d85;--add:#12301c;--addi:#6fdc8c;--del:#3a1717;--deli:#ff8a80;--hunk:#79b0ff}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif}
main{max-width:820px;margin:0 auto;padding:40px 20px 80px}
header{margin-bottom:28px;border-bottom:1px solid var(--line);padding-bottom:16px}
h1{font-size:1.6rem;margin:0 0 4px}
.meta{color:var(--sub);font-size:.875rem;margin:0}
.msg{margin:18px 0;padding:14px 18px;border-radius:14px;border:1px solid var(--line);background:var(--card)}
.msg.user{background:var(--user)}
.who{font-size:.75rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--sub);margin-bottom:6px}
.prose>:first-child{margin-top:0}.prose>:last-child{margin-bottom:0}
.prose p{margin:.6em 0}.prose h3,.prose h4,.prose h5,.prose h6{margin:1.2em 0 .4em;line-height:1.3}
.prose ul,.prose ol{padding-left:1.4em}.prose a{color:var(--accent)}
.prose blockquote{margin:.8em 0;padding:0 1em;border-left:3px solid var(--line);color:var(--sub)}
code,pre{font:13px/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
:not(pre)>code{background:var(--code);border:1px solid var(--line);border-radius:5px;padding:1px 5px}
.code{margin:.8em 0;border:1px solid var(--line);border-radius:10px;background:var(--code);overflow:hidden}
.code-lang{padding:4px 12px;font-size:.7rem;color:var(--sub);border-bottom:1px solid var(--line);text-transform:lowercase}
pre{margin:0;padding:12px 14px;overflow-x:auto;white-space:pre}
.t-keyword{color:var(--kw)}.t-string{color:var(--str)}.t-number{color:var(--num)}.t-comment{color:var(--com);font-style:italic}
.d-add{display:inline-block;width:100%;background:var(--add);color:var(--addi)}
.d-del{display:inline-block;width:100%;background:var(--del);color:var(--deli)}
.d-hunk{color:var(--hunk)}
details.tool{margin:10px 0;border:1px solid var(--line);border-radius:12px;background:var(--card)}
details.tool>summary{cursor:pointer;padding:9px 14px;list-style:none;display:flex;gap:10px;align-items:baseline;font-size:.875rem}
details.tool>summary::-webkit-details-marker{display:none}
details.tool>summary::before{content:"\\25B8";color:var(--sub);transition:transform .12s}
details.tool[open]>summary::before{transform:rotate(90deg)}
.tool-name{font-weight:600}.tool-target{color:var(--sub);font-family:ui-monospace,Menlo,monospace;font-size:.8rem}
.tool-status{color:var(--deli)}
details.tool>.code{margin:0 12px 12px}
`.trim();
