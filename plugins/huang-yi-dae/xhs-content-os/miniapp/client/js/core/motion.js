export const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
const activeMotion = new WeakMap();
const runningMotion = new Set();

motionPreference.addEventListener('change', (event) => {
  if (!event.matches) return;
  runningMotion.forEach((animation) => animation.cancel());
  runningMotion.clear();
});

// 同一元素的新动画会取消旧动画，因此快速切换时不会排队或跳回起点。
export function playMotion(node, keyframes, options = {}) {
  if (!node || motionPreference.matches || typeof node.animate !== 'function') return null;
  const previous = activeMotion.get(node);
  if (previous) previous.cancel();
  const animation = node.animate(keyframes, { fill: 'both', ...options });
  const previousWillChange = node.style.willChange;
  const usesTransform = keyframes.some((frame) => Object.prototype.hasOwnProperty.call(frame, 'transform'));
  if (usesTransform) node.style.willChange = 'transform, opacity';
  const releaseLayer = () => {
    if (usesTransform) node.style.willChange = previousWillChange;
  };
  activeMotion.set(node, animation);
  runningMotion.add(animation);
  animation.addEventListener('finish', () => {
    releaseLayer();
    runningMotion.delete(animation);
    if (activeMotion.get(node) === animation) activeMotion.delete(node);
  }, { once: true });
  animation.addEventListener('cancel', () => {
    releaseLayer();
    runningMotion.delete(animation);
  }, { once: true });
  return animation;
}

export function motionEnter(node, distance = 6) {
  return playMotion(node, [
    { opacity: 0, transform: `translateY(${distance}px)` },
    { opacity: 1, transform: 'translateY(0)' }
  ], { duration: 180, easing: 'cubic-bezier(.22, 1, .36, 1)' });
}

export function motionConfirm(node) {
  return playMotion(node, [
    { opacity: .55, transform: 'scale(.985)' },
    { opacity: 1, transform: 'scale(1)' }
  ], { duration: 160, easing: 'cubic-bezier(.2, 0, 0, 1)' });
}

export function motionFade(node) {
  return playMotion(node, [
    { opacity: .55 },
    { opacity: 1 }
  ], { duration: 160, easing: 'cubic-bezier(.2, 0, 0, 1)' });
}

export function setAnimatedText(node, text, animate = false) {
  if (!node || node.textContent === text) return;
  node.textContent = text;
  if (animate) motionFade(node);
}

export function setAnimatedCount(node, value) {
  if (!node) return;
  setAnimatedText(node, String(value), node.textContent !== '—');
}
