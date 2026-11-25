import { STYLES, buildFrame } from './engine.js';
import { drawFrame, resizeKeepingPicture } from './render.js';
import { drawAmbient, drawRings } from './styles.js';

const MIN_STYLE_WEIGHT = 0.001;

export function createRenderer(canvas, getMedia) {
  const layers = Object.fromEntries(STYLES.map((id) => [id, globalThis.document.createElement('canvas')]));

  function sizeLayers(width, height) {
    for (const layer of Object.values(layers)) {
      if (layer.width !== width || layer.height !== height) resizeKeepingPicture(layer, width, height);
    }
  }

  function drawStyle(id, context, width, height, scene, look, fade) {
    if (id === 'lasers') drawFrame(context, width, height, buildFrame(scene), fade);
    else if (id === 'ambient') drawAmbient(context, width, height, scene, getMedia(), look.lowPower);
    else drawRings(context, width, height, scene, look, getMedia());
  }

  return {
    canvas,
    resize(width, height) {
      resizeKeepingPicture(canvas, width, height);
      sizeLayers(width, height);
    },
    paint(scene, look, fade) {
      const { width, height } = canvas;
      sizeLayers(width, height);
      const target = canvas.getContext('2d');
      let mixed = 0;
      for (const id of STYLES) {
        const weight = scene.styleWeights[id];
        if (weight < MIN_STYLE_WEIGHT) continue;
        const layer = layers[id];
        drawStyle(id, layer.getContext('2d'), width, height, scene, look, fade);
        const total = mixed + weight;
        target.globalAlpha = mixed === 0 ? 1 : weight / total;
        target.drawImage(layer, 0, 0);
        mixed = total;
      }
      target.globalAlpha = 1;
    },
  };
}
