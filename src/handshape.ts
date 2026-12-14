// Shared check: is a palm detection really a hand? (kept separate so it can be unit tested)
type P = [number, number, number];
const d3 = (a: P, b: P) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Is this detection really a hand? Faces and cheeks fool the palm finder, so check the shape and where it sits. */
export function isHand(hd: { score: number; keypoints: [number, number, number][] }, faceBoxes: [number, number, number, number][]): boolean {
  const k = hd.keypoints as P[];
  if (k.length < 21) return false;
  // A hand's palm is roughly as wide as it is long, and the fingers branch out from it.
  const palmLen = d3(k[0], k[9]), palmWide = d3(k[5], k[17]);
  if (palmLen < 1e-3) return false;
  const ratio = palmWide / palmLen;
  if (ratio < 0.3 || ratio > 1.5) return false;
  const reach = [8, 12, 16, 20].map((t) => d3(k[0], k[t]) / palmLen);
  if (Math.max(...reach) > 3.2) return false; // fingers can't be three palms long
  // How much of the hand's box lies on a face?
  const xs = k.map((p) => p[0]), ys = k.map((p) => p[1]);
  const hx0 = Math.min(...xs), hx1 = Math.max(...xs), hy0 = Math.min(...ys), hy1 = Math.max(...ys);
  const hArea = Math.max(1, (hx1 - hx0) * (hy1 - hy0));
  for (const [fx, fy, fw, fh] of faceBoxes) {
    const ix = Math.max(0, Math.min(hx1, fx + fw) - Math.max(hx0, fx));
    const iy = Math.max(0, Math.min(hy1, fy + fh) - Math.max(hy0, fy));
    const onFace = (ix * iy) / hArea;
    // mostly on a face and about face-sized: that's the face; a real hand in front of the face scores high
    const faceSized = hArea > fw * fh * 0.45;
    if ((faceSized && onFace > 0.45) || (onFace > 0.6 && hd.score < 0.8)) return false;
  }
  return true;
}

