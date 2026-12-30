/* What a remotely used computer shows on its own screens while the privacy screen is on.
   One drawing for Windows and macOS: this file decides the shapes, the host only paints them. */
#pragma once
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* Coordinates are pixels from the top left. Colours are 0xRRGGBB and always opaque. */
typedef struct {
    void *context;
    void (*rect)(void *context, uint32_t colour, double x, double y, double width, double height, double radius);
    /* A disc, of which only the part inside the clip rectangle {x, y, width, height} is painted. */
    void (*disc)(void *context, uint32_t colour, double x, double y, double radius, const double clip[4]);
    void (*triangle)(void *context, uint32_t colour, const double points[6]);
    /* A black veil of this opacity; it only ever lies on something opaque. */
    void (*shade)(void *context, double opacity, double x, double y, double width, double height, double radius);
    /* One line, starting at x and centred on y. `measure` gives its width. */
    void (*text)(void *context, uint32_t colour, const char *utf8, double x, double y, double size, int bold);
    double (*measure)(void *context, const char *utf8, double size, int bold);
} ra_curtain_pen;

typedef struct {
    char title[96];
    char detail[256];
    char notice[256];
} ra_curtain_words;

/* `language` is a code such as "zh-Hans"; unknown ones get English. `since` is a local time such as "14:32". */
void ra_curtain_make_words(ra_curtain_words *out, const char *language, const char *computer, const char *since);

/* Paints a whole screen. With `picture` the person's own picture is already there, and only the note is added. */
void ra_curtain_draw(const ra_curtain_pen *pen, double width, double height, uint32_t seed,
                     const ra_curtain_words *words, int picture);

#ifdef __cplusplus
}
#endif
