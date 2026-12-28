function visibleScorePage(svgs, viewport) {
  let best = 0, visible = -1;
  for (const [i,svg] of svgs.entries()) {
    const rect = svg.getBoundingClientRect();
    const height = Math.min(viewport.bottom,rect.bottom) - Math.max(viewport.top,rect.top);
    if (height > visible) { visible = height; best = i; }
  }
  return best;
}

function scoreRasterSize(w, h, scale) {
  // Bound both the browser's SVG decode and the canvas backing store.
  const factor = Math.min(scale, 4096/w, 4096/h, Math.sqrt(8*1024*1024/(w*h)));
  if (!Number.isFinite(factor) || factor <= 0) throw new Error('琴谱页面尺寸无效');
  return [Math.max(1,Math.floor(w*factor)), Math.max(1,Math.floor(h*factor))];
}

export { scoreRasterSize, visibleScorePage };
