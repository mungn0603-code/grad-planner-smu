"""앱 아이콘·스플래시를 한 번에 다시 그린다(ADR 0041, 시안 A: 진행 링 + 학사모).

실행: python tools/icons.py   (Pillow·numpy 필요, 앱 의존성 아님)
원본 그림은 public/icon.svg와 같은 좌표(1024 캔버스)다. 4배로 그린 뒤 줄여 테두리를 부드럽게 한다.
만드는 것: public(파비콘·애플 터치·PWA 192/512·maskable), Android(런처·둥근 런처·적응형 앞/뒤, 스플래시), iOS(앱 아이콘, 스플래시)
"""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
SS = 4  # 슈퍼샘플링 배수
NAVY = (14, 32, 127)
SKY = (159, 194, 255)


def background(n: int) -> Image.Image:
    """남색 대각선 그라데이션(#2A4BD7 → #13288F → #08144F) + 오른쪽 위 은은한 빛(#4C6BFF). 화면의 소개 판과 같은 색"""
    y, x = np.mgrid[0:n, 0:n] / max(n - 1, 1)
    t = (x + y) / 2
    stops = [(0, (42, 75, 215)), (.45, (19, 40, 143)), (1, (8, 20, 79))]
    rgb = np.zeros((n, n, 3))
    for (a, ca), (b, cb) in zip(stops, stops[1:]):
        m = (t >= a) & (t <= b)
        k = ((t - a) / (b - a))[m][:, None]
        rgb[m] = np.array(ca) * (1 - k) + np.array(cb) * k
    d = np.hypot(x - .72, y - .10) / .75
    glow = np.clip(1 - d, 0, 1)[..., None] * .55
    rgb = rgb * (1 - glow) + np.array((76, 107, 255)) * glow
    return Image.fromarray(rgb.clip(0, 255).astype('uint8'), 'RGB').convert('RGBA')


def glyph(n: int, scale: float = 1.0) -> Image.Image:
    """투명 바탕 위 진행 링(75%) + 학사모. scale은 1024 기준 그림을 가운데로 줄이는 배수"""
    S = n * SS
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    k = S / 1024

    def P(x: float, y: float):  # 1024 좌표 → 캔버스(가운데 기준으로 scale)
        return ((512 + (x - 512) * scale) * k, (512 + (y - 512) * scale) * k)

    def layer():
        return Image.new('RGBA', (S, S), (0, 0, 0, 0))

    # 링: 옅은 바탕 원 + 위에서 시계 방향으로 75%
    r, w = 330, 54
    lay = layer(); d = ImageDraw.Draw(lay)
    c = P(512, 512); R = r * scale * k; W = w * scale * k
    box = [c[0] - R - W / 2, c[1] - R - W / 2, c[0] + R + W / 2, c[1] + R + W / 2]
    d.ellipse(box, outline=(255, 255, 255, 41), width=round(W))
    im = Image.alpha_composite(im, lay)
    lay = layer(); d = ImageDraw.Draw(lay)
    d.arc(box, -90, 180, fill=SKY + (255,), width=round(W))
    for a in (-90, 180):  # 둥근 끝
        ex, ey = c[0] + R * math.cos(math.radians(a)), c[1] + R * math.sin(math.radians(a))
        d.ellipse([ex - W / 2, ey - W / 2, ex + W / 2, ey + W / 2], fill=SKY + (255,))
    im = Image.alpha_composite(im, lay)

    # 학사모: 원본(capFill) 좌표를 translate(512 500) scale(.56) translate(-512 -440)으로 옮긴다
    def C(x: float, y: float):
        return P(512 + .56 * (x - 512), 500 + .56 * (y - 440))

    lay = layer(); d = ImageDraw.Draw(lay)
    band = [C(318, 444), C(318, 576)]
    band += [C(512 - 194 * math.cos(math.radians(t)), 576 + 92 * math.sin(math.radians(t))) for t in range(0, 181, 3)]
    band += [C(706, 444), C(512, 526)]
    d.polygon(band, fill=(255, 255, 255, 209))
    im = Image.alpha_composite(im, lay)
    lay = layer(); d = ImageDraw.Draw(lay)
    d.polygon([C(512, 214), C(862, 362), C(512, 510), C(162, 362)], fill=(255, 255, 255, 255))
    tw = 30 * .56 * scale * k
    d.line([C(862, 362), C(862, 540)], fill=SKY + (255,), width=round(tw))
    for (x, y, rr) in ((862, 362, 15), (862, 540, 15), (862, 570, 34)):
        cx, cy = C(x, y); rr = rr * .56 * scale * k
        d.ellipse([cx - rr, cy - rr, cx + rr, cy + rr], fill=SKY + (255,))
    im = Image.alpha_composite(im, lay)
    return im.resize((n, n), Image.LANCZOS)


def mask(n: int, kind: str) -> Image.Image:
    """모양 마스크: square(꽉 참), rounded(22.5% 모서리), circle"""
    S = n * SS
    m = Image.new('L', (S, S), 0); d = ImageDraw.Draw(m)
    if kind == 'square': d.rectangle([0, 0, S, S], fill=255)
    elif kind == 'rounded': d.rounded_rectangle([0, 0, S - 1, S - 1], radius=round(S * .225), fill=255)
    else: d.ellipse([0, 0, S - 1, S - 1], fill=255)
    return m.resize((n, n), Image.LANCZOS)


def icon(n: int, kind: str = 'rounded', scale: float = 1.0) -> Image.Image:
    im = Image.alpha_composite(background(n), glyph(n, scale))
    out = Image.new('RGBA', (n, n), (0, 0, 0, 0)); out.paste(im, (0, 0), mask(n, kind))
    return out


def splash(w: int, h: int) -> Image.Image:
    """흰 바탕 가운데 앱 아이콘(짧은 변의 26%) + 아래 '학점플래너'(남색)"""
    im = Image.new('RGB', (w, h), (255, 255, 255))
    s = round(min(w, h) * .26)
    tile = icon(s, 'rounded')
    font = ImageFont.truetype('C:/Windows/Fonts/malgunbd.ttf', max(12, round(s * .2)))
    d = ImageDraw.Draw(im); text = '학점플래너'
    tw = d.textlength(text, font=font); gap = round(s * .16); th = round(s * .2)
    top = (h - (s + gap + th)) // 2
    im.paste(tile, ((w - s) // 2, top), tile)
    d.text(((w - tw) / 2, top + s + gap), text, font=font, fill=NAVY)
    return im


def save(im: Image.Image, path: str, rgb: bool = False):
    p = ROOT / path; p.parent.mkdir(parents=True, exist_ok=True)
    (im.convert('RGB') if rgb else im).save(p, optimize=True)


if __name__ == '__main__':
    # 웹: 파비콘·PWA는 둥근 사각, 애플 터치·maskable은 꽉 찬 사각(운영체제가 모양을 깎는다). maskable은 안전 영역(지름 80%) 안으로 줄인다
    save(icon(48), 'public/favicon.png')
    save(icon(192), 'public/icon-192.png')
    save(icon(512), 'public/icon-512.png')
    save(icon(180, 'square'), 'public/apple-touch-icon.png', rgb=True)
    save(icon(512, 'square', .8), 'public/icon-maskable.png', rgb=True)
    # Android: 적응형 아이콘은 108dp 캔버스, 그림은 가운데 66dp 안(안드로이드 문서). 링 바깥 지름이 1024의 70%라 66/108/0.70 ≈ 0.87배
    res = 'android/app/src/main/res'
    for dpi, base in (('mdpi', 48), ('hdpi', 72), ('xhdpi', 96), ('xxhdpi', 144), ('xxxhdpi', 192)):
        save(icon(base, 'rounded'), f'{res}/mipmap-{dpi}/ic_launcher.png')
        save(icon(base, 'circle', .92), f'{res}/mipmap-{dpi}/ic_launcher_round.png')
        fg = base * 108 // 48
        save(glyph(fg, .87), f'{res}/mipmap-{dpi}/ic_launcher_foreground.png')
        save(background(fg), f'{res}/mipmap-{dpi}/ic_launcher_background.png', rgb=True)
    for name, (w, h) in {'drawable': (480, 320), 'drawable-land-mdpi': (480, 320), 'drawable-land-hdpi': (800, 480), 'drawable-land-xhdpi': (1280, 720),
                         'drawable-land-xxhdpi': (1600, 960), 'drawable-land-xxxhdpi': (1920, 1280), 'drawable-port-mdpi': (320, 480), 'drawable-port-hdpi': (480, 800),
                         'drawable-port-xhdpi': (720, 1280), 'drawable-port-xxhdpi': (960, 1600), 'drawable-port-xxxhdpi': (1280, 1920)}.items():
        save(splash(w, h), f'{res}/{name}/splash.png', rgb=True)
    # iOS: 앱 아이콘은 꽉 찬 사각(운영체제가 모서리를 깎는다), 스플래시 2732 세 장
    save(icon(1024, 'square'), 'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png', rgb=True)
    sp = splash(2732, 2732)
    for f in ('splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png'):
        save(sp, f'ios/App/App/Assets.xcassets/Splash.imageset/{f}', rgb=True)
    print('done')
