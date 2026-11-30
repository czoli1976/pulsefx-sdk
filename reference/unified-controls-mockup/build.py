#!/usr/bin/env python3
"""Generate mockup.html for the unified-controls FX panel mockup."""
from pathlib import Path

OUT = Path("/workspace/fx-mockups/unified-controls/mockup.html")

CSS = r"""
:root {
  --bg:#151515; --fg:#ececec; --muted:#9a9a9a; --line:#333; --accent:#6c9cf0;
  --panel:#1e1e1e; --warn:#e08a52; --spark:#3ddc97; --danger:#e05c5c; --purple:#b89af0;
}
* { box-sizing:border-box; }
html, body {
  margin:0; background:#101010; color:var(--fg);
  font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;
}
#page { width:1520px; padding:28px 28px 36px; }
.banner {
  background:#2a2214; border:1px solid #5a4a20; color:#e0b252;
  border-radius:8px; padding:10px 14px; margin-bottom:16px;
  font:600 13px/1.4 system-ui,sans-serif; letter-spacing:.2px;
}
.banner strong { color:#f0d080; }
.banner span { font-weight:400; color:#cbb27a; }
.legend {
  display:flex; flex-wrap:wrap; align-items:center; gap:10px 16px;
  margin:0 0 22px; font-size:12px; color:var(--muted);
}
.legend .lab { text-transform:uppercase; letter-spacing:.6px; font-size:11px; }
.legend .item { display:flex; align-items:center; gap:6px; }
#board {
  display:grid; grid-template-columns:repeat(4, 340px); gap:24px;
  align-items:start;
}
.frame { width:340px; }
.frame-label {
  margin:0 0 8px; padding:0 2px;
}
.frame-label h3 {
  margin:0 0 2px; font-size:13px; font-weight:700; color:#fff; letter-spacing:.2px;
}
.frame-label p { margin:0; font-size:11px; color:var(--muted); line-height:1.4; }

/* —— panel: match live aside —— */
.panel {
  position:relative; width:340px; background:#181818;
  border:1px solid var(--line); border-radius:0;
  padding:10px 14px 22px; overflow:hidden;
}
.panel-mark {
  font:600 10px/1 ui-monospace,monospace; letter-spacing:.8px;
  color:#c4a45a; text-transform:uppercase;
  padding:0 0 8px; margin:0 0 4px; border-bottom:1px solid #3a3220;
}
.panel section { border-bottom:1px solid var(--line); padding:10px 0 12px; }
.panel section:first-of-type { padding-top:8px; }
.panel section:last-of-type { border-bottom:0; padding-bottom:0; }
.panel h2 {
  font-size:12px; text-transform:uppercase; letter-spacing:.8px;
  color:var(--muted); margin:0 0 8px; display:flex; align-items:center;
  justify-content:space-between; gap:8px;
}
.panel h2.sub { margin-top:12px; }
.eh { display:flex; align-items:center; justify-content:space-between; gap:8px; margin:0 0 8px; }
.eh h2 { margin:0; flex:1; }
.fake-select, .lb-btn {
  width:100%; background:#111; color:var(--fg); border:1px solid var(--line);
  border-radius:6px; padding:6px 8px; font:inherit; text-align:left;
  display:flex; align-items:center; gap:8px; min-height:32px;
}
.fake-select { justify-content:space-between; }
.fake-select .caret, .lb-caret { color:var(--muted); font-size:10px; margin-left:auto; flex:none; }
.fake-select.mini { width:58%; flex:none; padding:4px 8px; min-height:28px; font-size:13px; }
.field { margin:6px 0; }
.field .fl { font-size:13px; margin:0 0 4px; color:var(--fg); }
.range-row { display:flex; align-items:center; gap:8px; margin:6px 0; font-size:13px; }
.range-row .rk { flex:none; }
.range {
  flex:1; height:4px; background:#2a2a2a; border-radius:999px; position:relative;
  min-width:0;
}
.range i {
  position:absolute; left:0; top:0; bottom:0; background:var(--accent); border-radius:999px;
}
.range i:after {
  content:""; position:absolute; right:-6px; top:50%; transform:translateY(-50%);
  width:12px; height:12px; background:var(--accent); border-radius:50%;
}
.range-row .rv { flex:none; font:12px ui-monospace,monospace; color:var(--muted); width:92px; text-align:right; }
label.row {
  display:flex; align-items:center; justify-content:space-between;
  gap:8px; margin:6px 0; font-size:13px;
}
.chips { display:flex; flex-wrap:wrap; gap:6px; margin:6px 0; }
.chips span, .chips b {
  background:#111; border:1px solid var(--line); color:var(--fg);
  padding:4px 10px; border-radius:999px; font:inherit; font-size:12px; font-weight:400;
  display:inline-block;
}
.chips .on { border-color:var(--accent); color:var(--accent); background:#1a2433; }
.note { font-size:11px; color:var(--muted); margin:4px 0 0; }
.note.mono { font-family:ui-monospace,monospace; }
.block-btn {
  width:100%; margin:6px 0; background:#111; color:var(--fg);
  border:1px solid var(--line); border-radius:6px; padding:6px; font:inherit;
}
.block-btn.live {
  border-color:#5a2a2a; color:#e08a8a; background:#1a1212;
}
.fxa-btns { display:flex; gap:6px; margin:6px 0; flex-wrap:wrap; }
.fxa {
  background:#243044; color:var(--accent); border:1px solid #2f4a76;
  border-radius:6px; padding:4px 10px; font:inherit; font-size:12px;
}
.fxa.ab-b { background:#2a3a2a; color:#7fe0a8; border-color:#2f6a46; }
.fxa.stop { background:#1a1212; color:#e08a8a; border-color:#5a2a2a; }

/* switches */
.switch { position:relative; width:34px; height:18px; flex:none; }
.switch i {
  position:absolute; inset:0; background:#333; border-radius:999px;
}
.switch i:before {
  content:""; position:absolute; width:14px; height:14px; left:2px; top:2px;
  background:#ddd; border-radius:50%;
}
.switch.on i { background:var(--accent); }
.switch.on i:before { transform:translateX(16px); }

/* status pills */
.sp {
  flex:none; font:600 10.5px ui-monospace,monospace; border-radius:999px;
  padding:2px 8px; border:1px solid #555; color:var(--muted); white-space:nowrap;
  line-height:1.4; text-transform:none; letter-spacing:0;
}
.sp[data-state=loading] { border-color:#2f4a76; color:#7aa7ff; }
.sp[data-state=ready] { border-color:#555; color:#9a9a9a; }
.sp[data-state=running] { border-color:#7a5a20; color:#e0b252; }
.sp[data-state=live] { border-color:#8a3030; color:#ff8a80; background:#2a1418; }
.sp[data-state=switching] { border-color:#7a5a20; color:#e0b252; }
.sp[data-state=off] { border-color:#444; color:#777; }

.tag {
  display:inline-block; font-size:10px; padding:0 6px; border-radius:999px;
  border:1px solid #444; color:var(--muted); margin-left:6px; vertical-align:middle;
  white-space:nowrap; line-height:16px; font-weight:500; letter-spacing:0;
  text-transform:none;
}
.tag.page { border-color:#5a4a20; color:#e0b252; }
.tag.sdk { border-color:#2f4a76; color:var(--accent); }
.tag.nom { border-color:#5a2a2a; color:#e08a8a; }

/* label + control + pill, matching the live page's .mrow */
.mrow { display:flex; gap:8px; align-items:center; margin:6px 0; }
.mrow .mlab { flex:none; font-size:13px; line-height:32px; color:var(--fg); }
.mrow .lb { flex:1; min-width:0; margin:0; }
.mrow > .sp { flex:none; }
.lb-wrap { margin:6px 0; }
.lb-wrap .mrow { margin:0; }
.lb-wrap .lb-menu { margin-top:0; }
.lb-wrap.switching .lb-menu { border-color:#7a5a20; }

/* custom listbox — the selected-state pill sits BESIDE the control, not inside it */
.lb { position:relative; margin:6px 0; }
.lb-btn .lb-name { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.lb.open .lb-btn { border-bottom-left-radius:0; border-bottom-right-radius:0; border-color:var(--accent); }
.lb.switching .lb-btn { border-color:#7a5a20; }
.lb.switching.open .lb-btn, .lb.switching .lb-menu { border-color:#7a5a20; }
.lb-menu {
  border:1px solid var(--accent); border-top:1px solid var(--line);
  border-radius:0 0 6px 6px; background:#111; overflow:hidden;
}
.lb-group {
  font:10px/1.2 system-ui,sans-serif; text-transform:uppercase; letter-spacing:.6px;
  color:var(--muted); padding:8px 10px 4px; background:#161616;
}
.lb-item {
  display:flex; align-items:center; justify-content:space-between; gap:8px;
  padding:5px 10px; font-size:12px; color:var(--fg);
}
.lb-item .n { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.lb-item.sel { background:#1a2433; color:var(--accent); }
.lb-item.live-row { background:#2a1418; }
.lb-foot {
  font:10.5px/1.35 system-ui,sans-serif; color:var(--muted);
  padding:6px 10px 8px; border-top:1px solid #2a2a2a; background:#141414;
}
.bar { height:6px; background:#2a2a2a; border-radius:4px; overflow:hidden; margin:4px 0 2px; }
.bar i { display:block; height:100%; background:#7aa7ff; width:42%; }
.hint {
  font-size:11px; color:#e0b252; margin:4px 0 0; background:#2a2214;
  border:1px solid #5a4a20; border-radius:6px; padding:5px 8px;
}
.settings { margin-top:2px; }
"""

def pill(state, text=None):
    return f'<span class="sp" data-state="{state}">{text or state}</span>'

def chips(items, on):
    bits = []
    for label in items:
        cls = "on" if label == on else ""
        bits.append(f'<span class="{cls}">{label}</span>')
    return '<div class="chips">' + "".join(bits) + "</div>"

def fake_select(text, mini=False):
    cls = "fake-select mini" if mini else "fake-select"
    return f'<div class="{cls}"><span>{text}</span><span class="caret">▾</span></div>'

def switch(on=False):
    return f'<span class="switch{" on" if on else ""}"><i></i></span>'

def row(label, right, disabled=False):
    cls = "row" + (" disabled" if disabled else "")
    style = ' style="opacity:.45"' if disabled else ""
    return f'<label class="{cls}"{style}>{label} {right}</label>'

def listbox(current_name, current_state, open=False, items=None, foot=None, switching=False, loading_bar=False, label=None):
    """Closed/open trigger is name + caret only. The selected-state pill sits in a
    .mrow to the right of the control (label + dropdown + pill), so it cannot
    overlay the model name. Pills on *items* inside an open menu stay on each row.
    """
    btn = (
        f'<div class="lb-btn"><span class="lb-name">{current_name}</span>'
        f'<span class="lb-caret">▾</span></div>'
    )
    bar = '<div class="bar" title="example download progress"><i></i></div>' if loading_bar else ""
    cls = "lb"
    if open:
        cls += " open"
    if switching:
        cls += " switching"
    menu = ""
    if open:
        body = []
        for it in items or []:
            if it.get("group"):
                body.append(f'<div class="lb-group">{it["group"]}</div>')
                continue
            icls = "lb-item"
            if it.get("sel"):
                icls += " sel"
            if it.get("state") == "live":
                icls += " live-row"
            body.append(
                f'<div class="{icls}"><span class="n">{it["name"]}</span>{pill(it["state"])}</div>'
            )
        foot_html = f'<div class="lb-foot">{foot}</div>' if foot else ""
        menu = f'<div class="lb-menu">{"".join(body)}{foot_html}</div>'
    lab = f'<span class="mlab">{label}</span>' if label else ""
    row = f'<div class="mrow">{lab}<div class="{cls}">{btn}{bar}</div>{pill(current_state)}</div>'
    if not open:
        return row
    wrap_cls = "lb-wrap" + (" switching" if switching else "")
    # Menu is a full-width sibling so item names are not squeezed by the label + pill.
    return f'<div class="{wrap_cls}">{row}{menu}</div>'

SEG_ITEMS = [
    {"group": "Segmentation"},
    {"name": "MediaPipe 256 × 256", "state": "ready"},
    {"name": "MediaPipe 256 × 144", "state": "ready"},
    {"name": "PP-HumanSegV2 256 × 144", "state": "loading", "sel": True},
    {"name": "MODNet 512 × 288", "state": "live"},
    {"name": "Longpipe xs 384 × 240", "state": "ready"},
    {"name": "Longpipe small 384 × 224", "state": "ready"},
    {"name": "Longpipe medium 512 × 320", "state": "ready"},
    {"name": "Longpipe large 640 × 400", "state": "ready"},
    {"name": "Longpipe xl 1280 × 768", "state": "ready"},
    {"name": "RVM MobileNetV3 fp16", "state": "ready"},
    {"name": "RVM MobileNetV3 fp32", "state": "ready"},
    {"group": "Face landmarker · used for props"},
    {"name": "Fast (192 px)", "state": "running"},
    {"name": "Accurate (256 px)", "state": "ready"},
]
LB_FOOT = "Custom listbox — a native &lt;select&gt; cannot host status pills."

NS_FAMILIES = ["Off", "FastEnhancer", "DPDFNet", "DFN3", "GTCRN", "Other"]
BG_OPTS = ["Off", "Blur", "Solid colour", "Media"]
VAD_OPTS = ["Off", "Silero fixed", "Silero adaptive", "Energy", "Earshot"]
PROP_OPTS = ["Off", "Party hat", "Star glasses", "Moustache", "Crown", "Glasses"]
RES = ["320×180", "640×360", "960×540", "1280×720", "1920×1080"]


def field(label, control):
    return f'<div class="field"><div class="fl">{label}</div>{control}</div>'

def source_block(audio_running=True):
    return f"""
    <section>
      <div class="eh"><h2>Camera <span class="tag page">page-side</span></h2>{pill("live")}</div>
      {fake_select("Sample video, pre-recorded call, 720p")}
      {chips(RES, "1280×720")}
      <p class="note">Capture size applies on the next Start.</p>
      <div class="block-btn">Stop camera</div>
      <p class="note mono">Negotiated size (example) 1280 × 720</p>
      <h2 class="sub">Audio source</h2>
      {field("Input", fake_select("Sample clip (noisy speech)"))}
      {field("Sample", fake_select("VCTK fullband"))}
      <div class="fxa-btns"><span class="fxa">Stop audio</span><span class="fxa {"ab-b" if audio_running else ""}">{"B · processed" if audio_running else "A · original"}</span></div>
    </section>
    """


def bg_block(mode, header_state, model=None, open_list=False):
    header = f'<div class="eh"><h2>Background</h2>{pill(header_state)}</div>'
    ch = chips(BG_OPTS, mode)
    if mode == "Off":
        return f"""
    <section>
      {header}
      {ch}
      <p class="note">Segmentation and compositing are not applied. The source picture is shown as-is.</p>
    </section>
        """
    name, state = model
    switching = header_state == "switching"
    lb = listbox(
        name, state, open=open_list,
        items=SEG_ITEMS if open_list else None,
        foot=LB_FOOT if open_list else None,
        switching=switching, loading_bar=switching,
        label="Model",
    )
    switch_bits = ""
    if switching:
        switch_bits = """
      <p class="hint">MODNet is still live on the output until the first mask from the new model lands.</p>
        """
    return f"""
    <section>
      {header}
      {ch}
      <div class="settings">
        {lb}
        {switch_bits}
        {chips(["Low", "High", "Custom"], "High")}
        <p class="note">Background is blurred on the GPU. Low and High are fixed presets; Custom sets the strength.</p>
        {row("fp16 body", switch(False))}
        {row("Shared GPU device", switch(False))}
        {row("Cooperative matrices", switch(False))}
        {row("Harmonise colours", switch(False))}
        {row("Smooth mask edges", switch(False))}
        {row("Hold uncertain mask", switch(True))}
        {row("Move mask with camera", switch(False))}
        <p class="note">All options apply live.</p>
      </div>
    </section>
    """


def ns_block(family, header_state, model=None):
    header = f'<div class="eh"><h2>Noise suppression</h2>{pill(header_state)}</div>'
    ch = chips(NS_FAMILIES, family)
    if family == "Off":
        return f"""
    <section>
      {header}
      {ch}
      <p class="note">No noise suppression. The audio track is passed through; background video is unchanged.</p>
    </section>
        """
    name, state = model
    # closed list of models in this family
    return f"""
    <section>
      {header}
      {ch}
      <div class="settings">
        {listbox(name, state, label="Model")}
        {row("Runs in", fake_select("auto (models.json)", mini=True))}
        {row("Attenuation limit", '<span class="note mono" style="margin:0">none (example)</span>')}
        <p class="note">The model list is grouped by family. A Light / Balanced / Strong preset row is the alternative (see notes).</p>
      </div>
    </section>
    """


def vad_block(mode, header_state):
    header = f'<div class="eh"><h2>Voice gate</h2>{pill(header_state)}</div>'
    ch = chips(VAD_OPTS, mode)
    if mode == "Off":
        return f"""
    <section>
      {header}
      {ch}
      <p class="note">The noise-suppression model keeps running; its output is not gated.</p>
    </section>
        """
    return f"""
    <section>
      {header}
      {ch}
      <div class="settings">
        {row("Gate mode", fake_select("Adaptive", mini=True))}
        {row("Compare with a second VAD", switch(False))}
        <p class="note">The gate only lowers the already-cleaned output; it never passes the raw input through.</p>
      </div>
    </section>
    """


def props_block(mode, header_state, landmarker=None):
    header = f'<div class="eh"><h2>Props <span class="tag">test page</span></h2>{pill(header_state)}</div>'
    ch = chips(PROP_OPTS, mode)
    if mode == "Off":
        return f"""
    <section>
      {header}
      {ch}
      <p class="note">Face tracking and prop drawing are off. The landmarker stays listed in the model list, unused.</p>
    </section>
        """
    lm_name, lm_state = landmarker or ("Fast (192 px)", "running")
    return f"""
    <section>
      {header}
      {ch}
      <div class="settings">
        <div class="range-row"><span class="rk">Scale</span><span class="range"><i style="width:50%"></i></span><span class="rv">example 100%</span></div>
        <div class="range-row"><span class="rk">Offset down/up</span><span class="range"><i style="width:50%"></i></span><span class="rv">example 0</span></div>
        {listbox(lm_name, lm_state, label="Landmarker")}
        {row("Show face landmarks <span class=\"tag\">debug</span>", switch(False))}
        <p class="note">Face-tracking model for props, with the same status pills as the segmentation list.</p>
      </div>
    </section>
    """


def logo_block(on=False):
    header = f'<div class="eh"><h2>Logo overlay</h2>{pill("live" if on else "off")}</div>'
    return f"""
    <section>
      {header}
      {chips(["Off", "On"], "On" if on else "Off")}
      {"<p class='note'>Drawn on the GPU as the last pass.</p>" if on else ""}
    </section>
    """


def provider_block():
    return f"""
    <section>
      <h2>Provider <span class="tag nom">fx-adapters: backlog</span></h2>
      {fake_select("Local loopback (this page)")}
      <p class="note">No connection is made to any provider.</p>
    </section>
    """


def panel(kind):
    # kind: a, b, c, d
    if kind == "a":
        body = [
            source_block(True),
            bg_block("Blur", "live", ("MODNet 512 × 288", "live"), open_list=False),
            ns_block("FastEnhancer", "live", ("FastEnhancer Tiny 48 kHz", "live")),
            vad_block("Silero adaptive", "live"),
            props_block("Party hat", "live", ("Fast (192 px)", "running")),
            logo_block(False),
            provider_block(),
        ]
    elif kind == "b":
        body = [
            source_block(True),
            bg_block("Off", "off"),
            ns_block("FastEnhancer", "live", ("FastEnhancer Tiny 48 kHz", "live")),
            vad_block("Silero adaptive", "live"),
            props_block("Off", "off"),
            logo_block(False),
            provider_block(),
        ]
    elif kind == "c":
        body = [
            source_block(True),
            bg_block("Blur", "switching", ("PP-HumanSegV2 256 × 144", "loading"), open_list=False),
            ns_block("FastEnhancer", "live", ("FastEnhancer Tiny 48 kHz", "live")),
            vad_block("Silero adaptive", "live"),
            props_block("Party hat", "live", ("Fast (192 px)", "running")),
            logo_block(False),
            provider_block(),
        ]
    elif kind == "d":
        body = [
            source_block(True),
            bg_block("Blur", "switching", ("PP-HumanSegV2 256 × 144", "loading"), open_list=True),
            ns_block("FastEnhancer", "live", ("FastEnhancer Tiny 48 kHz", "live")),
            vad_block("Silero adaptive", "live"),
            props_block("Party hat", "live", ("Fast (192 px)", "running")),
            logo_block(False),
            provider_block(),
        ]
    else:
        raise ValueError(kind)
    return '<aside class="panel"><div class="panel-mark">Mockup — not the live page</div>' + "".join(body) + "</aside>"


FRAMES = [
    ("a", "Frame A — Everything on, live",
     "Camera and audio running. Blur, FastEnhancer Tiny, voice gate and a prop are all live."),
    ("b", "Frame B — Background Off, noise suppression on",
     "Segmentation and compositing are off. The source picture is unchanged. NS and the voice gate stay live."),
    ("c", "Frame C — Mid-switch, list closed",
     "PP-HumanSegV2 is loading. MODNet stays live on the output until the first new mask lands."),
    ("d", "Frame D — Model list open, all pill states",
     "Same mid-switch as C, with the custom listbox open. Landmarker is running for the prop."),
]

frames_html = []
for key, title, desc in FRAMES:
    frames_html.append(
        f'<div class="frame" id="frame-{key}">'
        f'<div class="frame-label"><h3>{title}</h3><p>{desc}</p></div>'
        f'{panel(key)}</div>'
    )

html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=1520">
<title>FX SDK · unified controls mockup</title>
<style>{CSS}</style>
</head>
<body>
<div id="page">
  <div class="banner">
    <strong>UI MOCKUP</strong>
    <span> — not the live test page. Layout and pill states only; any figures are labelled “example” and are not measurements.</span>
  </div>
  <div class="legend">
    <span class="lab">Model pills</span>
    <span class="item">{pill("loading")} downloading or initialising</span>
    <span class="item">{pill("ready")} cached, not inferring</span>
    <span class="item">{pill("running")} inferring, not on the output track</span>
    <span class="item">{pill("live")} this model’s output is on the published track</span>
    <span class="item" style="flex-basis:100%;margin-top:2px">Noise suppression is grouped by model family. Alternative: Light / Balanced / Strong presets that pick a recommended model, with the full list as an advanced picker — families are preferred because these models differ by sample rate and architecture, not just strength.</span>
  </div>
  <div id="board">
    {''.join(frames_html)}
  </div>
</div>
</body>
</html>
"""
OUT.write_text(html)
print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")
