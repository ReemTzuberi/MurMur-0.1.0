import { isHand } from "../src/handshape";
function hand(cx: number, cy: number, s: number, score = 0.9) {
  const k: [number, number, number][] = [];
  k.push([cx, cy, 0]);
  const xs = [-0.5, -0.3, 0, 0.25, 0.45]; // thumb..pinky roots
  for (let f = 0; f < 5; f++) for (let j = 1; j <= 4; j++) {
    const x = cx + xs[f] * s * (f === 0 ? 1 + j * 0.3 : 1), y = cy - s * (f === 0 ? 0.3 + j * 0.2 : 0.9 + (j - 1) * 0.3);
    k.push([x, y, 0]);
  }
  return { score, keypoints: k };
}
const ok = (name: string, v: boolean) => { console.log((v ? "PASS " : "FAIL ") + name); if (!v) process.exitCode = 1; };
ok("open hand alone", isHand(hand(300, 400, 100), []));
ok("hand beside the face", isHand(hand(500, 400, 100), [[100, 100, 200, 250]]));
ok("face-sized blob on the face is rejected", !isHand(hand(200, 330, 160, 0.6), [[100, 100, 200, 250]]));
ok("weak small blob on the face is rejected", !isHand(hand(200, 250, 60, 0.6), [[100, 100, 200, 250]]));
ok("confident small hand in front of face kept", isHand(hand(200, 250, 60, 0.92), [[100, 100, 200, 250]]));
const flat = hand(300, 400, 100); for (const p of flat.keypoints) p[0] = 300 + (p[0] - 300) * 0.05;
ok("collapsed shape rejected", !isHand(flat, []));
