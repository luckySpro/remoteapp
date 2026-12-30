#include "CurtainArt.h"
#include <math.h>
#include <stdio.h>
#include <string.h>

enum { MAX_TILES = 128 };

/* Every palette runs from a deep ink to one warm or bright accent, so any mixture of its colours belongs together. */
typedef struct {
    uint32_t ink, ground[4], shape[3], accent;
} palette;

static const palette kPalettes[] = {
    {0x12183a, {0x182048, 0x1f2959, 0x2b3a86, 0x4458b8}, {0x2b3a86, 0x4458b8, 0x8d9df0}, 0xffcf70},
    {0x0b2430, {0x0f2f3d, 0x143b4a, 0x1b5a66, 0x2a8285}, {0x1b5a66, 0x2a8285, 0x8fd6c4}, 0xff8a66},
    {0x2a1233, {0x351842, 0x432052, 0x692f73, 0x9a4691}, {0x692f73, 0x9a4691, 0xeb9fc4}, 0xffc38a},
    {0x16241c, {0x1c2f25, 0x243c2f, 0x355e46, 0x55865c}, {0x355e46, 0x55865c, 0xb6d79a}, 0xf6e08a},
    {0x1c1f26, {0x252932, 0x2f3440, 0x4a5264, 0x717c93}, {0x4a5264, 0x717c93, 0xc6cede}, 0xff7a45},
    {0x33121d, {0x421826, 0x54202f, 0x842f42, 0xb84a55}, {0x842f42, 0xb84a55, 0xf4a698}, 0xffd9a0},
};

/* A small generator: the same seed always gives the same picture, on every system. */
static uint32_t next(uint32_t *state) {
    *state += 0x9E3779B9u;
    uint32_t h = *state;
    h = (h ^ (h >> 16)) * 0x21F0AAADu;
    h = (h ^ (h >> 15)) * 0x735A2D97u;
    return h ^ (h >> 15);
}
static int below(uint32_t *state, int count) { return (int)(next(state) % (uint32_t)count); }
static double between(uint32_t *state, double low, double high) {
    return low + (high - low) * (next(state) & 0xFFFFFF) / (double)0xFFFFFF;
}

typedef struct {
    const ra_curtain_pen *pen;
    const palette *colours;
    double width, height, unit; /* unit: what shapes and words are measured in */
    uint32_t state;
    int accent_every; /* one shape in this many is lit */
} canvas;

static void rect(canvas *c, uint32_t colour, double x, double y, double w, double h, double radius) {
    c->pen->rect(c->pen->context, colour, x, y, w, h, radius);
}
static void disc(canvas *c, uint32_t colour, double x, double y, double radius, const double clip[4]) {
    c->pen->disc(c->pen->context, colour, x, y, radius, clip);
}
static uint32_t shape_colour(canvas *c, int ground) {
    static const uint8_t weights[8] = {1, 1, 1, 2, 2, 2, 2, 0};
    int shape = weights[below(&c->state, 8)];
    if (below(&c->state, c->accent_every) == 0) return c->colours->accent;
    if (ground == 3 && shape == 1) shape = 2;
    if (ground == 2 && shape == 0) shape = 1;
    return c->colours->shape[shape];
}

/* Quarters, rings, halves, dots and triangles on a grid with a few large tiles. Each picture uses its own few kinds. */
static void mosaic(canvas *c) {
    static const uint8_t grounds[10] = {0, 0, 0, 0, 0, 1, 1, 1, 2, 3};
    const double s = round(c->unit * between(&c->state, 0.75, 1.5));
    const int columns = (int)ceil(c->width / s) | 1, rows = (int)ceil(c->height / s) | 1;
    const double left = floor((c->width - columns * s) / 2), top = floor((c->height - rows * s) / 2);
    const int large = 2 + below(&c->state, 6);
    int kinds[5];
    for (int i = 0; i < 5; ++i) kinds[i] = below(&c->state, 8);
    kinds[0] = 0;
    uint8_t taken[MAX_TILES][MAX_TILES];
    memset(taken, 0, sizeof(taken));
    for (int row = 0; row < rows && row < MAX_TILES - 1; ++row) for (int column = 0; column < columns && column < MAX_TILES - 1; ++column) {
        if (taken[row][column]) continue;
        double t = s;
        if (below(&c->state, large) == 0 && !taken[row][column + 1] && column + 1 < columns && row + 1 < rows) {
            t = s * 2;
            taken[row][column + 1] = taken[row + 1][column] = taken[row + 1][column + 1] = 1;
        }
        const double x = left + column * s, y = top + row * s;
        const int ground = grounds[below(&c->state, 10)], right = below(&c->state, 2), low = below(&c->state, 2);
        const uint32_t back = c->colours->ground[ground], front = shape_colour(c, ground);
        const double cx = x + (right ? t : 0), cy = y + (low ? t : 0), ox = x + (right ? 0 : t), oy = y + (low ? 0 : t);
        const double clip[4] = {x, y, t, t};
        rect(c, back, x, y, t, t, 0);
        switch (below(&c->state, 9) ? kinds[below(&c->state, 5)] : 8) {
        case 0: disc(c, front, cx, cy, t, clip); break;
        case 1:
            disc(c, front, cx, cy, t, clip);
            disc(c, back, cx, cy, t * 0.66, clip);
            disc(c, front, cx, cy, t * 0.33, clip);
            break;
        case 2:
            if (right) disc(c, front, low ? x + t : x, y + t / 2, t / 2, clip);
            else disc(c, front, x + t / 2, low ? y + t : y, t / 2, clip);
            break;
        case 3: disc(c, front, x + t / 2, y + t / 2, t * 0.34, clip); break;
        case 4: {
            const double points[6] = {cx, cy, ox, cy, cx, oy};
            c->pen->triangle(c->pen->context, front, points);
            break;
        }
        case 5:
            disc(c, front, cx, cy, t / 2, clip);
            disc(c, front, ox, oy, t / 2, clip);
            break;
        case 6: /* a leaf: two quarters meeting in the corners */
            disc(c, front, cx, cy, t, clip);
            rect(c, front, right ? x + t / 2 : x, low ? y + t / 2 : y, t / 2, t / 2, 0);
            break;
        case 7:
            for (int i = 0; i < 4; ++i)
                disc(c, front, x + t * (i & 1 ? 0.72 : 0.28), y + t * (i & 2 ? 0.72 : 0.28), t * 0.13, clip);
            break;
        default: break;
        }
    }
}

/* Bands that turn at random and join into long winding ribbons. */
static void ribbons(canvas *c) {
    const double s = round(c->unit * between(&c->state, 0.9, 1.7));
    const int lines = 1 + below(&c->state, 3);
    const uint32_t back = c->colours->ground[below(&c->state, 2)];
    const uint32_t outer = c->colours->shape[1], inner = below(&c->state, 2) ? c->colours->shape[2] : c->colours->ground[2];
    for (double y = 0; y < c->height; y += s) for (double x = 0; x < c->width; x += s) {
        const double clip[4] = {x, y, s, s};
        const int turn = below(&c->state, 2);
        rect(c, back, x, y, s, s, 0);
        const uint32_t lit = below(&c->state, c->accent_every * 2) == 0 ? c->colours->accent : inner;
        for (int corner = 0; corner < 2; ++corner) {
            const double cx = x + ((corner ^ turn) ? s : 0), cy = y + (corner ? s : 0);
            for (int i = 0; i < lines; ++i) {
                const double half = 0.34 * (lines - i) / lines;
                disc(c, i % 2 ? lit : outer, cx, cy, s * (0.5 + half), clip);
                /* the inside of this band is what lies inside the narrower ones, painted from here inwards */
            }
            if (lines == 1) disc(c, lit, cx, cy, s * 0.62, clip);
            for (int i = lines - 1; i >= 0; --i) {
                const double half = 0.34 * (lines - i) / lines;
                const uint32_t colour = i == 0 ? back : (i - 1) % 2 ? lit : outer;
                if (i == 0 && lines == 1) disc(c, outer, cx, cy, s * 0.38, clip);
                disc(c, colour, cx, cy, s * (0.5 - half), clip);
            }
        }
    }
}

/* Overlapping scales, each a few rings deep. */
static void scales(canvas *c) {
    const double r = c->unit * between(&c->state, 0.8, 1.5), step = r * between(&c->state, 0.45, 0.6);
    const int rings = 2 + below(&c->state, 3), flip = below(&c->state, 2);
    int row = 0;
    for (double line = -r; line < c->height + r * 2; line += step, ++row) {
        const double y = flip ? c->height - line : line;
        for (double x = (row & 1) ? 0 : -r; x < c->width + r * 2; x += r * 2) {
            const double clip[4] = {x - r, y - r, r * 2, r * 2};
            const uint32_t lit = shape_colour(c, 0), dark = c->colours->ground[below(&c->state, 2)];
            disc(c, c->colours->ink, x, y, r, clip);
            for (int i = 0; i < rings; ++i)
                disc(c, i % 2 ? dark : lit, x, y, r * (0.94 - 0.94 * i / rings), clip);
        }
    }
}

/* A folded sheet of triangles, lit from one side. */
static void facets(canvas *c) {
    const double s = c->unit * between(&c->state, 0.9, 1.8), h = s * 0.866;
    const double fx = between(&c->state, -1, 1), fy = between(&c->state, -1, 1);
    const uint32_t tones[6] = {c->colours->ground[0], c->colours->ground[1], c->colours->ground[2],
                               c->colours->shape[1], c->colours->shape[1], c->colours->shape[2]};
    int row = 0;
    for (double y = 0; y < c->height; y += h, ++row) for (int i = -2; (i - 2) * s / 2 < c->width; ++i) {
        const double x = i * s / 2;
        const int up = (i + row) & 1;
        const double light = 2.5 + 2.2 * (fx * (x / c->width - 0.5) + fy * (y / c->height - 0.5)) * 2 + between(&c->state, -1.6, 1.6);
        const int tone = light < 0 ? 0 : light > 5 ? 5 : (int)light;
        const uint32_t colour = below(&c->state, c->accent_every * 2) == 0 ? c->colours->accent : tones[tone];
        /* a hair larger than its place, so that no line shows between two of them */
        const double e = 0.6, base = up ? y + h + e : y - e, tip = up ? y - e : y + h + e;
        const double points[6] = {x - e, base, x + s + e, base, x + s / 2, tip};
        c->pen->triangle(c->pen->context, colour, points);
    }
}

/* Rows of rounded bars of different lengths. */
static void bars(canvas *c) {
    const double h = c->unit * between(&c->state, 0.45, 0.95), gap = h * between(&c->state, 0.12, 0.3);
    const int upright = below(&c->state, 2);
    const double along = upright ? c->height : c->width, across = upright ? c->width : c->height;
    rect(c, c->colours->ground[0], 0, 0, c->width, c->height, 0);
    for (double line = -h * 0.4; line < across; line += h + gap) {
        double at = -between(&c->state, 0, h * 3);
        while (at < along) {
            const double length = h * (1 + below(&c->state, 6) * 0.8);
            const uint32_t colour = below(&c->state, 4) == 0 ? c->colours->ground[1] : shape_colour(c, 0);
            if (upright) rect(c, colour, line, at, h, length, h / 2);
            else rect(c, colour, at, line, length, h, h / 2);
            at += length + gap;
        }
    }
}

/* A few large discs of rings that lie over each other. */
static void orbits(canvas *c) {
    const double all[4] = {0, 0, c->width, c->height};
    const int count = 9 + below(&c->state, 6);
    rect(c, c->colours->ground[0], 0, 0, c->width, c->height, 0);
    for (int i = 0; i < count; ++i) {
        /* one per slice of the way round, so that they never crowd into one corner */
        const double angle = 6.28318 * (i + between(&c->state, 0, 0.8)) / count;
        const double x = c->width * (0.5 + 0.52 * cos(angle)), y = c->height * (0.5 + 0.52 * sin(angle));
        const double r = c->unit * between(&c->state, 1.3, 3.4);
        const int rings = 1 + below(&c->state, 5), ground = below(&c->state, 3);
        const uint32_t lit = shape_colour(c, ground), dark = c->colours->ground[ground];
        for (int k = 0; k < rings; ++k) disc(c, k % 2 ? dark : lit, x, y, r * (rings - k) / rings, all);
        if (below(&c->state, 3) == 0) disc(c, c->colours->accent, x, y, r * 0.14, all);
    }
}

/* Three quiet squares and a lit circle: the icon of RemoteApp. */
static void mark(canvas *c, double x, double y, double size) {
    const double side = size * 0.43, step = size * 0.57;
    const double cx = x + step + side / 2, cy = y + step + side / 2, radius = side * 0.56;
    const double clip[4] = {cx - radius - 1, cy - radius - 1, radius * 2 + 2, radius * 2 + 2};
    rect(c, c->colours->shape[1], x, y, side, side, side * 0.3);
    rect(c, c->colours->shape[1], x + step, y, side, side, side * 0.3);
    rect(c, c->colours->shape[1], x, y + step, side, side, side * 0.3);
    disc(c, c->colours->accent, cx, cy, radius, clip);
}

/* A small card that floats above the picture and is only as wide as its words. */
static void note(canvas *c, const ra_curtain_words *words, double middle) {
    const ra_curtain_pen *pen = c->pen;
    const char *lines[3] = {words->title, words->detail, words->notice};
    double sizes[3] = {c->unit * 0.32, c->unit * 0.165, c->unit * 0.165}, wide = 0;
    const double room = fmin(c->width * 0.8, c->unit * 8);
    for (int i = 0; i < 3; ++i) {
        const double width = pen->measure(pen->context, lines[i], sizes[i], i == 0);
        if (width > room) sizes[i] *= room / width;
        wide = fmax(wide, fmin(width, room));
    }
    const double pad = c->unit * 0.36, icon = c->unit * 0.62, gap = c->unit * 0.32, h = c->unit * 1.42;
    const double w = ceil(pad + icon + gap + wide + pad * 1.15), x = floor((c->width - w) / 2), y = floor(middle - h / 2);
    const double radius = c->unit * 0.34, left = x + pad + icon + gap;
    for (int i = 10; i > 0; --i) {
        const double grow = c->unit * 0.035 * i;
        pen->shade(pen->context, 0.035, x - grow, y - grow + c->unit * 0.12, w + grow * 2, h + grow * 2, radius + grow);
    }
    rect(c, 0xfcfbf8, x, y, w, h, radius);
    mark(c, x + pad, y + (h - icon) / 2, icon);
    pen->text(pen->context, c->colours->ink, lines[0], left, y + h * 0.31, sizes[0], 1);
    pen->text(pen->context, c->colours->shape[0], lines[1], left, y + h * 0.565, sizes[1], 0);
    pen->text(pen->context, 0x77757c, lines[2], left, y + h * 0.745, sizes[2], 0);
}

void ra_curtain_draw(const ra_curtain_pen *pen, double width, double height, uint32_t seed,
                     const ra_curtain_words *words, int picture) {
    static void (*const styles[])(canvas *) = {mosaic, ribbons, scales, facets, bars, orbits};
    enum { STYLES = sizeof(styles) / sizeof(styles[0]), PALETTES = sizeof(kPalettes) / sizeof(kPalettes[0]) };
    double unit = floor(fmin(width / 11, height / 9));
    if (unit < 8) unit = 8;
    canvas c = {pen, &kPalettes[0], width, height, unit, seed, 12};
    if (picture) {
        note(&c, words, height - unit * 1.5);
        return;
    }
    /* Neighbouring seeds never share a style or a palette, so every change is a visible one. */
    c.colours = &kPalettes[(seed + seed / PALETTES) % PALETTES];
    c.accent_every = 9 + below(&c.state, 10);
    rect(&c, c.colours->ink, 0, 0, width, height, 0);
    styles[seed % STYLES](&c);
    note(&c, words, height / 2);
}

void ra_curtain_make_words(ra_curtain_words *out, const char *language, const char *computer, const char *since) {
    static const struct { const char *code, *title, *since, *notice; } table[] = {
        {"zh-Hans", "正在远程使用", "%s 开始", "键盘和鼠标已锁定，远程结束后自动恢复"},
        {"zh-Hant", "正在遠端使用", "%s 開始", "鍵盤和滑鼠已鎖定，遠端結束後自動恢復"},
        {"ja", "リモートで使用中", "%s から", "キーボードとマウスはロック中です。終了すると元に戻ります"},
        {"ko", "원격으로 사용 중", "%s부터", "키보드와 마우스가 잠겨 있으며 원격 사용이 끝나면 자동으로 풀립니다"},
        {"de", "Wird aus der Ferne benutzt", "seit %s", "Tastatur und Maus sind gesperrt, bis die Fernsitzung endet"},
        {"fr", "Utilisé à distance", "depuis %s", "Clavier et souris verrouillés jusqu’à la fin de la session à distance"},
        {"es", "En uso a distancia", "desde las %s", "Teclado y ratón bloqueados hasta que termine la sesión remota"},
        {"pt", "Em uso remoto", "desde %s", "Teclado e mouse bloqueados até o fim da sessão remota"},
        {"en", "In use remotely", "since %s", "Keyboard and mouse are locked until the remote session ends"},
    };
    const size_t count = sizeof(table) / sizeof(table[0]);
    size_t row = count - 1;
    for (size_t i = 0; language && i < count; ++i) if (!strcmp(language, table[i].code)) row = i;
    char start[48];
    snprintf(start, sizeof(start), table[row].since, since ? since : "");
    snprintf(out->title, sizeof(out->title), "%s", table[row].title);
    snprintf(out->detail, sizeof(out->detail), "%.160s  ·  %s  ·  RemoteApp", computer ? computer : "", start);
    snprintf(out->notice, sizeof(out->notice), "%s", table[row].notice);
}
