import { STYLES, buildFrame } from './engine.js';
import { drawFrame, openOpaqueContext, resizeKeepingPicture } from './render.js';
import { drawAmbient, drawRings, drawShow } from './styles.js';

const MIN_STYLE_WEIGHT = 0.001;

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
      target.globalAlpha = 1;
    },
  };
}
