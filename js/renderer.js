import { LIMITS, STYLES, buildFrame, effectiveBrightness } from './engine.js';
import { capLight, drawFrame, openOpaqueContext, resizeKeepingPicture } from './render.js';
import { drawAmbient, drawRings, drawShow } from './styles.js';

const MIN_STYLE_WEIGHT = 0.001;
const MIN_STROBE_GLOW = 0.002;
const STROBE_PEAK_ALPHA = 0.35;

function drawStrobe(target, width, height, scene) {
  if (scene.strobeGlow < MIN_STROBE_GLOW) return;
  target.globalCompositeOperation = 'lighter';
  target.globalAlpha = Math.min(1, scene.strobeGlow * STROBE_PEAK_ALPHA * (effectiveBrightness(scene) / LIMITS.brightness.max));
  target.fillStyle = 'rgb(255, 255, 255)';
  target.fillRect(0, 0, width, height);
  target.globalCompositeOperation = 'source-over';
  capLight(target, width, height, effectiveBrightness(scene));
}

export function createRenderer(canvas, getMedia) {
  const layers = Object.fromEntries(STYLES.map((id) => [id, globalThis.document.createElement('canvas')]));

  function sizeLayers(width, height) {
    for (const layer of Object.values(layers)) {
      if (layer.width !== width || layer.height !== height) resizeKeepingPicture(layer, width, height);
    }
  }

  function drawStyle(id, context, width, height, scene, fade) {
    if (id === 'lasers') drawFrame(context, width, height, buildFrame(scene), fade);
    else if (id === 'ambient') drawAmbient(context, width, height, scene, getMedia());
    else if (id === 'show') drawShow(context, width, height, scene);
    else drawRings(context, width, height, scene, getMedia());
  }

  return {
    canvas,
    resize(width, height) {
      resizeKeepingPicture(canvas, width, height);
      sizeLayers(width, height);
    },
    paint(scene, fade) {
      const { width, height } = canvas;
      sizeLayers(width, height);
      const target = openOpaqueContext(canvas);
      let mixed = 0;
      for (const id of STYLES) {
        const weight = scene.styleWeights[id];
        if (weight < MIN_STYLE_WEIGHT) continue;
        const layer = layers[id];
        drawStyle(id, openOpaqueContext(layer), width, height, scene, fade);
        const total = mixed + weight;
        target.globalAlpha = mixed === 0 ? 1 : weight / total;
        target.drawImage(layer, 0, 0);
        mixed = total;
      }
      drawStrobe(target, width, height, scene);
      target.globalAlpha = 1;
    },
  };
}
