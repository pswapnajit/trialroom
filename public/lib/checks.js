// Photo coach: judges a shopper photo before any try-on credit is spent.
// Pure functions. The page feeds them MediaPipe pose landmarks and simple pixel statistics.

// MediaPipe Pose landmark indices.
export const L = { nose: 0, lEar: 7, rEar: 8, lShoulder: 11, rShoulder: 12, lWrist: 15, rWrist: 16, lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnkle: 27, rAnkle: 28 };

const seen = (p, min = 0.5) => p && (p.visibility ?? 1) >= min && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;

/**
 * @param {Array<Array<{x:number,y:number,z?:number,visibility?:number}>>} poses  normalised landmarks per detected person
 * @param {{width:number,height:number,bytes:number}} size  the original file
 * @param {{mean:number,std:number}} light  luminance 0–255 over the whole image
 * @returns {Array<{id:string,level:'pass'|'warn'|'fail',title:string,detail:string}>}
 */
export function photoChecks(poses, size, light) {
  const out = [];
  const add = (id, level, title, detail) => out.push({ id, level, title, detail });

  if (!poses.length) {
    add('person', 'fail', 'No person found', 'Use a photo where one person stands in the frame. Try-on needs a body to dress.');
  } else if (poses.length > 1) {
    add('person', 'fail', `${poses.length} people in the photo`, 'Try-on dresses exactly one adult. Crop the photo to just you.');
  } else {
    add('person', 'pass', 'One person', 'Exactly one person in the frame.');
  }

  const p = poses[0];
  if (p) {
    const head = seen(p[L.nose]);
    const feet = seen(p[L.lAnkle], 0.4) || seen(p[L.rAnkle], 0.4);
    const knees = seen(p[L.lKnee], 0.4) || seen(p[L.rKnee], 0.4);
    const hips = seen(p[L.lHip], 0.4) || seen(p[L.rHip], 0.4);
    if (head && feet) add('length', 'pass', 'Full length', 'Head to feet are in the frame, so long garments can be placed.');
    else if (head && knees) add('length', 'warn', 'Cut off below the knees', 'Fine for tops. For kurtas, dresses and trousers, step back so your feet are in the frame.');
    else if (head && hips) add('length', 'warn', 'Waist-up photo', 'Fine for shirts and tees. Anything longer will be guessed. A full-length photo fits better.');
    else if (!head) add('length', 'fail', 'Head not visible', 'Your face must be in the frame so the result still looks like you.');
    else add('length', 'fail', 'Too close', 'Only your face and shoulders are visible. Step back to show at least your waist.');

    const ls = p[L.lShoulder], rs = p[L.rShoulder], lh = p[L.lHip], rh = p[L.rHip];
    if (seen(ls) && seen(rs)) {
      const shoulderW = Math.abs(ls.x - rs.x) * size.width;
      const torso = seen(lh, 0.3) && seen(rh, 0.3) ? Math.abs((ls.y + rs.y) / 2 - (lh.y + rh.y) / 2) * size.height : shoulderW * 1.6;
      const ratio = shoulderW / torso;
      if (ratio >= 0.5) add('facing', 'pass', 'Facing the camera', 'Both shoulders are square to the lens.');
      else add('facing', 'warn', 'Turned sideways', 'Face the camera straight on. A side view hides half the garment.');

      // Arms pressed across the body hide the torso the garment is drawn on.
      const minX = Math.min(ls.x, rs.x), maxX = Math.max(ls.x, rs.x);
      const top = Math.min(ls.y, rs.y), bottom = seen(lh, 0.3) ? Math.max(lh.y, rh?.y ?? lh.y) : top + 0.3;
      const crossing = [p[L.lWrist], p[L.rWrist]].filter((w) => seen(w, 0.5) && w.x > minX + 0.15 * (maxX - minX) && w.x < maxX - 0.15 * (maxX - minX) && w.y > top && w.y < bottom);
      if (crossing.length) add('arms', 'warn', 'Hands in front of the body', 'Let your arms hang by your sides so the garment has a clear torso to sit on.');
      else add('arms', 'pass', 'Torso clear', 'Arms are out of the way.');
    } else {
      add('facing', 'warn', 'Shoulders not clear', 'Stand facing the camera with both shoulders visible.');
    }
  }

  const short = Math.min(size.width, size.height);
  if (short < 512) add('size', 'fail', `Too small (${size.width}×${size.height})`, 'Use a photo at least 512 px on its shorter side.');
  else if (short < 768) add('size', 'warn', `Small photo (${size.width}×${size.height})`, 'It will work, but details such as prints come out softer below 768 px.');
  else add('size', 'pass', `${size.width}×${size.height}`, 'Plenty of detail.');

  if (light.mean < 70) add('light', 'warn', 'Dark photo', 'Stand facing a window or turn on a light. Dark photos lose the garment’s colour.');
  else if (light.mean > 230 || (light.mean > 200 && light.std < 35)) add('light', 'warn', 'Very bright photo', 'The photo is washed out. Move out of direct sun.');
  else if (light.std < 28) add('light', 'warn', 'Flat, low-contrast photo', 'Stand a little away from the wall so you stand out from the background.');
  else add('light', 'pass', 'Good light', 'Even exposure with enough contrast.');

  return out;
}

/** Overall verdict: any fail blocks the try-on; warnings let it run. */
export function verdict(checks) {
  if (checks.some((c) => c.level === 'fail')) return 'fail';
  if (checks.some((c) => c.level === 'warn')) return 'warn';
  return 'pass';
}

/** Mean and standard deviation of luminance from RGBA pixels (sampled). */
export function lightStats(rgba, step = 4) {
  let n = 0, sum = 0, sum2 = 0;
  for (let i = 0; i < rgba.length; i += 4 * step) {
    const y = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    sum += y; sum2 += y * y; n++;
  }
  const mean = sum / n;
  return { mean, std: Math.sqrt(Math.max(0, sum2 / n - mean * mean)) };
}

/** Size to send: shrink so the long side is at most `max` px (uploads faster, stays well under 4 MB). */
export function fitWithin(width, height, max = 1600) {
  const k = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * k), height: Math.round(height * k), scaled: k < 1 };
}
