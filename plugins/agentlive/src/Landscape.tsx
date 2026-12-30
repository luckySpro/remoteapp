import { useEffect, useRef } from 'react'

// A fixed-seed pixel landscape, composed at the actual aspect ratio of the window.
function paint(canvas: HTMLCanvasElement) {
  const g = canvas.getContext('2d')!
  const h = (canvas.height = 108)
  const w = (canvas.width = Math.round((h * canvas.clientWidth) / canvas.clientHeight))
  if (!w) return
  const sun = Math.round(w * 0.708)
  let seed = 174
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  function rect(x: number, y: number, dx: number, dy: number, color: string) {
    g.fillStyle = color
    g.fillRect(Math.round(x), Math.round(y), Math.round(dx), Math.round(dy))
  }
  const sky = g.createLinearGradient(0, 0, 0, 79)
  sky.addColorStop(0, '#fffdf900')
  sky.addColorStop(0.6, '#ffebcc')
  sky.addColorStop(1, '#ffce98')
  g.fillStyle = sky
  g.fillRect(0, 0, w, 80)
  for (let y = -13; y <= 13; y++) {
    const r = Math.round(Math.sqrt(13.2 ** 2 - y * y))
    rect(sun - r, 43 + y, 2 * r, 1, y < 0 ? '#ffc679' : '#ffb571')
  }
  function cloud(x: number, y: number, scale: number) {
    for (const [dx, dy, width, height] of [
      [0, 0, 40, 2],
      [7, -3, 31, 4],
      [11, -5, 13, 2],
      [18, -9, 12, 5],
      [21, -11, 7, 2],
      [27, -6, 7, 4],
      [35, -1, 11, 2],
      [-5, 4, 13, 1],
      [29, 5, 13, 1],
    ]) {
      rect(x + dx * scale, y + dy * scale, width * scale, Math.max(1, height * scale), '#ffdeba')
      if (height > 1) rect(x + dx * scale, y + dy * scale - 1, width * scale, (height - 1) * scale, '#fff5e2')
    }
  }
  cloud(w * 0.09, 27, 0.9)
  cloud(w * 0.31, 43, 0.7)
  cloud(w * 0.79, 21, 1)
  cloud(sun - 47, 37, 0.52)
  cloud(w * 0.94, 37, 0.75)
  function bird(x: number, y: number) {
    for (const [dx, dy] of [
      [-3, -1],
      [-2, -1],
      [-1, 0],
      [0, 1],
      [1, 0],
      [2, -1],
      [3, -1],
    ])
      rect(x + dx, y + dy, 1, 1, '#926c55')
  }
  bird(w * 0.54, 22)
  bird(w * 0.54 + 12, 17)
  bird(w * 0.54 + 18, 25)
  // distant ridges, lit from the right
  function ridge(anchors: number[], color: string, light: string, rough: number) {
    let drift = 0
    for (let x = 0; x < w; x++) {
      const t = (x / w) * (anchors.length - 1),
        i = Math.floor(t),
        slope = anchors[i + 1] - anchors[i]
      drift = drift * 0.9 + (random() - 0.5) * rough
      const y = Math.round(anchors[i] + (t - i) * slope + drift)
      rect(x, y, 1, 82 - y, color)
      if (slope > 0) rect(x, y, 1, Math.min(80 - y, 2 + random() * 3 + Math.max(0, drift)), light)
    }
  }
  ridge([42, 49, 38, 47, 52, 43, 58, 56, 46, 57, 61, 56, 44, 49, 38, 48, 39], '#efcdad', '#ffe0bc', 1.9)
  ridge([44, 52, 48, 57, 64, 55, 49, 59, 68, 66, 63, 55, 61, 52, 47, 56, 43], '#b5c2bf', '#d5d2ba', 1.7)
  ridge([48, 57, 53, 62, 69, 71, 65, 71, 73, 69, 66, 72, 63, 59, 60, 51, 47], '#89aaaa', '#abbeb1', 1.6)
  function pine(x: number, y: number, size: number, shade: string, light: string) {
    rect(x, y - size, 1, size, shade)
    for (let j = 2; j < size - 1; j++) {
      const r = Math.floor(
        (j * 0.19 + 0.8) * (1 - (((size - j) % Math.ceil(size * 0.24)) / size) * 2.9) + random(),
      )
      rect(x - r, y - size + j, Math.max(1, 2 * r + 1), 1, shade)
      if (r > 1) rect(x + 1, y - size + j, r, 1, light)
    }
  }
  for (let x = 0; x < w; x++) {
    const y = 77 - 15 * Math.pow(Math.abs(x / w - 0.5) * 2, 1.4) + Math.sin(x * 0.06) * 2
    rect(x, y, 1, 81 - y, '#658f8a')
    if (random() < 0.47) pine(x, y + 1, 3 + Math.floor(random() * 7), '#658f8a', '#79a094')
  }
  rect(0, 79, w, 29, '#a8ced0')
  rect(0, 79, w, 1, '#ffe6b8')
  for (let i = 0; i < w * 0.75; i++) {
    const x = random() * w,
      y = 80 + random() * 28
    rect(
      x,
      y,
      1 + random() * 13,
      1,
      Math.abs(x - sun) < 24 + random() * 10 ? '#ffdfa3' : random() > 0.5 ? '#85b9c4' : '#d3e0cc',
    )
  }
  for (let i = 0; i < 44; i++)
    rect(sun - 4 + (random() - 0.5) * 26, 80 + random() * 25, 2 + random() * 9, 1, '#fff5cd')
  for (const right of [false, true]) {
    const at = (x: number) => (right ? w - x - 1 : x)
    const n = w * (right ? 0.3 : 0.405)
    for (let x = 0; x < n; x++) {
      const y = (right ? 52 : 58) + (right ? 32 : 26) * Math.pow(x / n, 0.85) + Math.sin(x / 13) * 2
      rect(at(x), y, 1, 85 - y, '#487870')
      if (random() < 0.32 && x < n * 0.88)
        pine(at(x), y + 3, Math.floor((10 + random() * 17) * (1 - x / n) + 4), '#487870', '#619482')
    }
    for (let x = 0; x < n; x++) {
      const y = 75 + Math.pow(x / n, 2.3) * 12 + Math.sin(x * 0.045) * 2 + random() * 1.5
      rect(at(x), y, 1, 89 - y, '#699663')
      rect(at(x), y, 1, 2 + random() * 3, '#b3bf69')
      rect(at(x), 88, 1, random() * 2, '#5f8d86')
    }
  }
  // Oak boards, glowing windows, stepped tile roof and chimney.
  const house = Math.round(w * 0.164),
    base = 80
  function cabin(x: number, y: number) {
    const board = (u: number, v: number, width: number, height: number, c: string) =>
      rect(x + u, y + v, width, height, c)
    for (let i = 0; i < 5; i++) board(8 + Math.sin(i) * 2, -25 - i * 3, 3 + i, 2 + (i % 2), '#fff9e7')
    board(-12, -12, 27, 12, '#a05d3e')
    board(-11, -12, 12, 12, '#f9bd71')
    board(8, -22, 3, 8, '#925941')
    board(7, -23, 5, 2, '#68473c')
    for (let j = 0; j <= 10; j++) {
      board(-5 - j, -21 + j, 16 + j * 2, 2, '#8d4837')
      board(-5 - j, -21 + j, 16 + j * 2, 1, j % 3 ? '#df633c' : '#f88348')
      board(-5 - j * 0.72, -20 + j, j * 1.44 + 1, 1, '#fac470')
    }
    board(-12, -1, 27, 2, '#785337')
    board(-8, -7, 5, 7, '#8b543b')
    board(-7, -6, 3, 3, '#ffdf7b')
    board(-6, -14, 3, 3, '#804132')
    board(5, -8, 6, 5, '#754636')
    board(6, -7, 4, 3, '#ffe392')
    board(8, -7, 1, 3, '#ad6742')
    for (let i = 0; i < 5; i++) {
      board(17 + i * 5, -3, 2, 5, '#906142')
      board(17 + i * 5, -2, 5, 1, '#b47d4e')
    }
  }
  cabin(house, base)
  for (const right of [false, true]) {
    const edge = (x: number) => (right ? w - x - 1 : x)
    const n = (right ? 0.365 : 0.47) * w
    for (let i = 0; i < 10; i++) {
      const x = Math.floor(random() * Math.min(n * 0.55, w * (right ? 0.21 : 0.088)))
      pine(edge(x), 94, Math.floor((1 - x / n) * (26 + random() * 31)), '#315d54', '#407563')
    }
    for (let x = 0; x < n; x++) {
      const y = 84 + Math.pow(x / n, 1.8) * 25 + 2 * Math.sin(x / 11) + random() * 2
      rect(edge(x), y, 1, 112 - y, '#416d48')
      rect(edge(x), y, 1, 3 + random() * 7, '#78a34e')
      rect(edge(x), y - 1, 1, 2 + random() * 2, '#b9c651')
      if (random() < 0.2) {
        const c = ['#ffe698', '#f99340', '#fffae5', '#ee7543'][Math.floor(random() * 4)]
        rect(edge(x), y - 3, 1, 4, '#72944e')
        rect(edge(x), y - 3, 2, 2, c)
      }
      if (random() < 0.45) rect(edge(x), y + 8 + random() * 14, 2, 2, '#64954b')
    }
  }
}

export function Landscape() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current!
    const observer = new ResizeObserver(() => {
      if (canvas.clientHeight) paint(canvas)
    })
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])
  return <canvas ref={ref} className="landscape" aria-hidden="true" />
}
