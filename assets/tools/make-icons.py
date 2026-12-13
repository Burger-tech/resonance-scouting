"""Builds every scouting icon from the chatfieldrobotics.org logo (potrace SVG)."""
import re, sys, os
src, repo, out = sys.argv[1], sys.argv[2], sys.argv[3]
paths = [re.sub(r'\s+', ' ', p).strip() for p in re.findall(r'<path d="([^"]+)"\s*/>', open(src).read(), re.S)]
RED_TOP, RED_BOT, BLACK, WHITE = "#CC1F29", "#8E0D15", "#080808", "#FFFFFF"

# ---------- SVG (web favicon, README, in-app) ----------
def svg_logo(cx, cy, h, fill):
    s = h / 336; w = 300 * s
    body = ''.join(f'<path d="{p}"/>' for p in paths)
    return (f'<g transform="translate({cx - w/2:.3f} {cy - h/2:.3f}) scale({s:.5f})">'
            f'<g transform="translate(0 336) scale(0.1 -0.1)" fill="{fill}">{body}</g></g>')
def bracket_d(a, b, arm):
    return (f"M{a} {a+arm}V{a}H{a+arm}M{b-arm} {a}H{b}V{a+arm}"
            f"M{b} {b-arm}V{b}H{b-arm}M{a+arm} {b}H{a}V{b-arm}")
grad = (f'<defs><linearGradient id="red" x1="0" y1="0" x2="0" y2="1">'
        f'<stop offset="0" stop-color="{RED_TOP}"/><stop offset="1" stop-color="{RED_BOT}"/></linearGradient></defs>')
def tile_svg(rx=112, title=True):
    t = '<title>Resonance Scouting</title>' if title else ''
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">{t}{grad}'
            f'<rect width="512" height="512" rx="{rx}" fill="url(#red)"/>'
            + svg_logo(256, 256, 319, WHITE)
            + f'<path d="{bracket_d(58, 454, 74)}" fill="none" stroke="{BLACK}" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>'
            '</svg>\n')
open(f'{repo}/web/public/favicon.svg', 'w').write(tile_svg())
open(f'{repo}/assets/icon.svg', 'w').write(tile_svg())
open(f'{out}/square.svg', 'w').write(tile_svg(rx=0, title=False))       # apple-touch / legacy
open(f'{out}/round.svg', 'w').write(
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">{grad}<circle cx="54" cy="54" r="54" fill="url(#red)"/>'
    + svg_logo(54, 54, 52, WHITE)
    + f'<path d="{bracket_d(25, 83, 11)}" fill="none" stroke="{BLACK}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>')
open(f'{out}/legacy.svg', 'w').write(
    f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108">{grad}<rect x="6" y="6" width="96" height="96" rx="18" fill="url(#red)"/>'
    + svg_logo(54, 54, 60, WHITE)
    + f'<path d="{bracket_d(17, 91, 13)}" fill="none" stroke="{BLACK}" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/></svg>')

# ---------- Android vector drawables ----------
def vd_logo(cx, cy, h, color):
    s = h / 336; w = 300 * s
    inner = '\n'.join(f'            <path android:fillColor="{color}" android:pathData="{p}" />' for p in paths)
    # point p -> p * scale + translate; potrace flips y, so scaleY is negative.
    return (f'        <group android:translateX="{cx - w/2:.4f}" android:translateY="{cy - h/2 + h:.4f}"\n'
            f'            android:scaleX="{s/10:.6f}" android:scaleY="{-s/10:.6f}">\n{inner}\n        </group>')
def vd_brackets(a, b, arm, w, color):
    return (f'    <path android:pathData="{bracket_d(a, b, arm)}" android:strokeColor="{color}"\n'
            f'        android:strokeWidth="{w}" android:strokeLineCap="round" android:strokeLineJoin="round" />')
def vector(body, aapt=False, size=108):
    ns = ' xmlns:aapt="http://schemas.android.com/aapt"' if aapt else ''
    return (f'<?xml version="1.0" encoding="utf-8"?>\n'
            f'<!-- Generated from the chatfieldrobotics.org logo; see assets/README.md. -->\n'
            f'<vector xmlns:android="http://schemas.android.com/apk/res/android"{ns}\n'
            f'    android:width="{size}dp" android:height="{size}dp"\n'
            f'    android:viewportWidth="108" android:viewportHeight="108">\n{body}\n</vector>\n')
def vd_gradient_fill(path):
    return (f'    <path android:pathData="{path}">\n'
            f'        <aapt:attr name="android:fillColor">\n'
            f'            <gradient android:type="linear" android:startX="54" android:startY="0" android:endX="54" android:endY="108">\n'
            f'                <item android:offset="0" android:color="{RED_TOP}" />\n'
            f'                <item android:offset="1" android:color="{RED_BOT}" />\n'
            f'            </gradient>\n        </aapt:attr>\n    </path>')
D = f'{repo}/android/app/src/main/res/drawable'
# Adaptive icon: the visible circle is r=36 around (54,54); the safe zone r=33.
open(f'{D}/ic_launcher_background.xml', 'w').write(vector(vd_gradient_fill("M0,0h108v108h-108z"), aapt=True))
fg = vd_logo(54, 54, 40, WHITE) + '\n' + vd_brackets(31, 77, 8.5, 3, BLACK)
open(f'{D}/ic_launcher_foreground.xml', 'w').write(vector(fg))
mono = vd_logo(54, 54, 40, "#FFFFFFFF") + '\n' + vd_brackets(31, 77, 8.5, 3, "#FFFFFFFF")
open(f'{D}/ic_launcher_monochrome.xml', 'w').write(vector(mono))
# In-app brand tile (rounded square, same art as the web favicon).
rr = "M23,0H85A23,23 0 0,1 108,23V85A23,23 0 0,1 85,108H23A23,23 0 0,1 0,85V23A23,23 0 0,1 23,0Z"
tile = vd_gradient_fill(rr) + '\n' + vd_logo(54, 54, 67.3, WHITE) + '\n' + vd_brackets(12.2, 95.8, 15.6, 5, BLACK)
open(f'{D}/scouting_logo.xml', 'w').write(vector(tile, aapt=True, size=48))
print("ok")
