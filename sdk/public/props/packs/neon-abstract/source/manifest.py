# Writes props.json (fx-props/1). Run from .: python3 neon-abstract/source/manifest.py neon-abstract
# The SDK reads top-level anchor/offset/scale/tilt, `animation` (sprite sheet) and `render: 'shader'` + `shader` (the WGSL flame)
# through pulsefx-compositor/prop-pack.mjs (loadPropPack / packPropSpec), on face anchors (face props batch, 29 Nov 2026).
# `palm` blocks are a proposal only (hand tracking was dropped); `layers`, `particles`, `heatDistortion`, `intensityFrom` describe the art.
# Placement (render/place.json) for flame and tract-logo was tuned on the live SDK output (sample call clip, 29 Nov 2026).
import json, hashlib, sys
P = sys.argv[1]
sha = lambda f: hashlib.sha256(open(f'{P}/{f}', 'rb').read()).hexdigest()
place = json.load(open('render/place.json'))
CC0 = 'CC0-1.0'
meta = {
 'neon-grid-visor': ('Neon grid visor', 'Synthwave visor: magenta neon rim, cyan perspective grid, striped horizon sun.'),
 'glitch-band': ('Glitch band', 'RGB-split glitch eye band with sliced rows, data blocks and scanlines.'),
 'particle-aura': ('Particle aura', 'Arc of ~2,600 glowing particles and star flares floating over the head.'),
 'wire-icosphere': ('Wireframe icosphere', 'Geodesic sphere (42 nodes, 120 edges as 6-sided tubes) with a translucent core, hovering above the head.'),
 'flow-ribbon': ('Flow ribbon', 'Twisting neon ribbon loop around the head, cyan to magenta in 8 bands.'),
 'flame': ('Flame (animated)', 'Big multi-layer flame (core/mid/outer) with rising embers and heat shimmer, rising from the top of the head. '
           'Procedural WGSL shader (SDK pulsefx-compositor/shaders/flame.wgsl: palm/flame.wgsl plus the audio uniforms); the 48-frame 24 fps sprite sheet is the fallback. '
           'Can follow the call audio level (audioReactive).'),
 'tract-logo': ('Tract logo (glowing)', 'Official Tract logo (sonos/tract) with a pulsing blue neon glow and light sweep, 24 frames @ 12 fps, above the head. '
                'NOT CC0: MIT OR Apache-2.0 artwork, Tract/Sonos trademark - FLAGGED, see stickers/tract-logo/NOTICE.md.'),
}
GATE = {'show': 'open-hand', 'minExtendedFingers': 4, 'onFrames': 3, 'offFrames': 6, 'fadePerSecond': 4}
REQ = 'hand tracking (palm landmarks) - not in the SDK (dropped 29 Nov 2026); palm blocks are a proposal, see palm/HAND-TRACKING.md'
def anim(pid, sheet, frames, cols, rows, fw, fh, fps, W, H):
    return {'sheet': sheet, 'sheetSha256': sha(sheet), 'frames': frames, 'cols': cols, 'rows': rows, 'frameSize': {'w': fw, 'h': fh},
            'fps': fps, 'loop': True, 'frameFiles': f'stickers/{pid}/frame-{{000..{frames - 1:03d}}}.png', 'frameFileSize': {'w': W, 'h': H},
            'note': 'Read by the SDK: setProp({src: sheet, animation: {cols, rows, frames, fps}}) draws the sheet; loadPropPack / packPropSpec map this block.'}
props = []
for pid in ['neon-grid-visor', 'glitch-band', 'particle-aura', 'wire-icosphere', 'flow-ribbon', 'flame', 'tract-logo']:
    s = place[pid]
    e = {'id': pid, 'type': s['type'], 'file': s['file'], 'sha256': sha(s['file']), 'anchor': s['anchor'], 'offset': s['offset'], 'scale': s['scale']}
    if 'tilt' in s: e['tilt'] = s['tilt']
    e.update(label=meta[pid][0], description=meta[pid][1], thumbnail=f'thumbs/{pid}.webp', author='PulseFX SDK', license=CC0)
    if pid == 'flame':
        e['render'] = 'shader'
        e['shader'] = {'sdkWgsl': 'pulsefx-compositor/shaders/flame.wgsl', 'sdkPass': 'pulsefx-compositor/flame-pass.mjs', 'wgsl': 'palm/flame.wgsl', 'wgslSha256': sha('palm/flame.wgsl'), 'pass': 'palm/flame-pass.mjs', 'passSha256': sha('palm/flame-pass.mjs'),
                       'uniforms': {'time': 's', 'loopSeconds': 2, 'liveLoopSeconds': 8, 'intensity': 1.0, 'scale': 'palm.scale', 'heat': 1.0, 'seed': 7},
                       'composite': 'copy scene rect to scratch, draw quad sampling it (overlay.wgsl pattern); additive light + heat warp of the video behind'}
        e['layers'] = [{'name': 'outer', 'halfWidth': 0.30, 'colour': [1.0, 0.22, 0.03]}, {'name': 'mid', 'halfWidth': 0.20, 'colour': [1.0, 0.52, 0.10]},
                       {'name': 'core', 'halfWidth': 0.085, 'colour': [1.0, 0.92, 0.70]}, {'name': 'glow', 'gain': 0.28, 'blend': 'additive'}]
        e['particles'] = {'type': 'embers', 'count': 24, 'max': 32, 'motion': 'rise and fade, integer cycles per loop (seamless)'}
        e['heatDistortion'] = {'enabled': True, 'strength': 1.0, 'maxOffset': 0.028, 'source': 'scene behind the quad'}
        e['intensityFrom'] = 'audio-level'
        e['intensity'] = {'default': 1.0, 'range': [0.35, 1.5]}
        # v1.3.0 (audio flame batch): read by the SDK (props.mjs AUDIO_REACTIVE_DEFAULTS; packPropSpec copies it). Off by default:
        # the app turns it on and feeds a level with fx.followAudioLevel(track). Gains and follower settings are design choices.
        e['audioReactive'] = {'enabled': False, 'sensitivity': 1.0, 'height': 0.45, 'brightness': 0.5, 'core': 0.8, 'embers': 1.0,
                              'sheetScale': 0.35, 'sheetRate': 1.0, 'attackMs': 40, 'releaseMs': 350, 'floorDb': -50, 'ceilDb': -12,
                              'source': 'processed call audio (pulsefx-audio output track) via fx.followAudioLevel(track); read-only AnalyserNode tap',
                              'drives': 'shader: height x (1 + height*L) and width x (1 + 0.4*height*L), brightness x (1 + brightness*L) and glow x (1 + 2*brightness*L), core x (1 + core*L), embers x (1 + embers*L, max 48); '
                                        'sheet fallback: size x (1 + sheetScale*L) about the base, playback x (1 + sheetRate*L); L = clamp(level*sensitivity, 0, 1), level 0 = idle loop',
                              'sdk': 'pulsefx-core/audio-level.mjs (level), pulsefx-compositor/prop-pass.mjs (uniforms); palm/audio-level.mjs is the older app-side helper'}
        e['palm'] = {'anchor': 'palm', 'offset': {'x': 0, 'y': -0.35}, 'scale': 3.2, 'units': 'palm widths (|landmark 5 - landmark 17|); offset is the flame base from the palm centre, scale is flame height',
                     'orient': 'screen', **GATE, 'requires': REQ, 'code': 'palm/palm-anchor.mjs',
                     'sheet': {'scale': 5.69, 'baseAt': 0.975, 'note': 'sprite height in palm widths and base row when render = sheet'}}
        e['fallback'] = [{'render': 'sheet', 'when': 'the WGSL flame pipeline cannot be built (SDK prop-pass.mjs switches automatically)', 'animation': 'animation'},
                         {'anchor': 'forehead', 'when': 'always today (no hand tracking in the SDK)', 'uses': 'top-level anchor/offset/scale'}]
        e['animation'] = anim(pid, 'stickers/flame-sheet.png', 48, 8, 6, 112, 168, 24, 256, 384)
        e['animation']['bakedFrom'] = 'palm/flame.wgsl mode 1 (straight alpha, no heat warp), source/palm-render.mjs + source/flame_bake.py'
    if pid == 'tract-logo':
        e['license'] = 'MIT OR Apache-2.0'
        e['licenseFlag'] = 'FLAGGED: not CC0. Logo artwork from sonos/tract assets/tract-logo (repo dual MIT/Apache-2.0, no separate logo licence). Tract is a Sonos project; the logo is a trademark - copyright licence does not grant trademark rights. Get Sonos/tract sign-off before shipping publicly. See stickers/tract-logo/NOTICE.md.'
        e['author'] = 'Tract logo: sonos/tract contributors; glow animation: PulseFX SDK'
        e['render'] = 'sheet'
        e['palm'] = {'anchor': 'palm', 'offset': {'x': 0, 'y': -1.7}, 'scale': 2.4, 'baseAt': 0.85, 'units': 'palm widths; scale is sprite height, offset puts the sprite base just above the fingertips',
                     'orient': 'screen', **GATE, 'requires': REQ, 'code': 'palm/palm-anchor.mjs'}
        e['fallback'] = [{'anchor': 'forehead', 'when': 'always today (no hand tracking in the SDK)', 'uses': 'top-level anchor/offset/scale'}]
        e['animation'] = anim(pid, 'stickers/tract-logo-sheet.png', 24, 6, 4, 168, 224, 12, 288, 384)
    props.append(e)
man = {'schema': 'fx-props/1', 'name': 'neon-abstract', 'version': '1.3.0', 'license': 'CC0-1.0 AND (MIT OR Apache-2.0)', 'author': 'PulseFX SDK',
       'description': 'Procedurally generated abstract neon props (original work, CC0) plus one flagged third-party prop (tract-logo, MIT OR Apache-2.0 + trademark). '
                      'Units: sticker offset/scale in face widths; mesh offset in canonical-face cm, mesh scale multiplies the glb metres x 100; palm blocks (a proposal: no hand tracking in the SDK) in palm widths.',
       'basePath': 'public/props/packs/neon-abstract/', 'props': props}
json.dump(man, open(f'{P}/props.json', 'w'), indent=2); print(len(props), 'props')
