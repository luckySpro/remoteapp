/**
 * The host injects input in display coordinates (0..1), while one window fills the viewer.
 * This converts between the two with the window position the host last reported.
 */
export function createWindowMap() {
  const FULL = { x: 0, y: 0, w: 1, h: 1 };
  let rect = FULL;
  let next = null;

  const apply = (point) => ({ x: rect.x + point.x * rect.w, y: rect.y + point.y * rect.h });

  return {
    /** While a button is held the origin stays put: otherwise dragging a window by its title
     *  bar feeds its own movement back into the pointer and it runs away. */
    set(value) {
      const wanted = value && value.w > 0 && value.h > 0 ? { x: value.x, y: value.y, w: value.w, h: value.h } : FULL;
      if (value && next?.held) next.rect = wanted;
      else {
        rect = wanted;
        next = null;
      }
    },
    point: (point) => (point && rect !== FULL ? { ...point, ...apply(point) } : point),
    event(event) {
      if (!event || typeof event !== 'object') return event;
      const mapped = rect !== FULL && Number.isFinite(event.x) && Number.isFinite(event.y) ? { ...event, ...apply(event) } : event;
      if (event.type === 'pointer') {
        if (event.buttons && !next) next = { held: true, rect: null };
        else if (!event.buttons && next) {
          if (next.rect) rect = next.rect;
          next = null;
        }
      }
      return mapped;
    },
  };
}
