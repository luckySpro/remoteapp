// Covers the picture while the remote display changes its size: the last frame softens and stretches to the picture
// area, and fades out once a frame with the new shape is on screen.
const SHAPE = 0.02; // the encoder rounds sizes, so the shapes only match closely
const GIVE_UP = 9000; // while the host works
const SETTLE = 2500; // after it answered: some programs refuse the size they were given

export function createMorph({ video, stage, viewer }) {
  let cover = null;
  let generation = 0;
  let timer;

  function remove() {
    const old = cover;
    cover = null;
    clearTimeout(timer);
    if (!old) return;
    old.classList.add('out');
    setTimeout(() => old.remove(), 320);
  }

  function start() {
    generation++;
    clearTimeout(timer);
    timer = setTimeout(remove, GIVE_UP);
    if (cover || !video.videoWidth || video.readyState < 2) return;
    const scale = Math.min(1, 960 / video.videoWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    try {
      canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    } catch {
      return;
    }
    const room = viewer.getBoundingClientRect();
    const picture = video.getBoundingClientRect();
    if (!room.width || !room.height || !picture.width || !picture.height) return;
    cover = document.createElement('div');
    cover.id = 'morph';
    cover.setAttribute('aria-hidden', 'true');
    canvas.style.transform = `translate(${picture.left - room.left}px,${picture.top - room.top}px) scale(${picture.width / room.width},${picture.height / room.height})`;
    cover.append(canvas);
    stage.after(cover); // below the connection card, which has to stay readable
    canvas.getBoundingClientRect(); // starts the transition from the place of the picture
    canvas.style.transform = 'translate(-2.5%,-2.5%) scale(1.05)'; // blurred edges stay outside
    cover.classList.add('on');
  }

  /** `size` is the display that is shown from now on. Without it nothing changed and the picture comes back at once. */
  function finish(size) {
    if (!cover) return clearTimeout(timer);
    const shape = size && (size.pixelWidth || size.width) / (size.pixelHeight || size.height);
    if (!shape) return remove();
    const mine = ++generation;
    const until = performance.now() + SETTLE;
    const check = () => {
      if (mine !== generation || !cover) return;
      const fits = video.readyState >= 2 && video.videoHeight && Math.abs(video.videoWidth / video.videoHeight / shape - 1) < SHAPE;
      if (fits || performance.now() > until) remove();
      else setTimeout(check, 60);
    };
    // A still desktop may send no other frame, so this looks at the picture and does not wait for one.
    setTimeout(check, 250);
  }

  return { start, finish };
}
