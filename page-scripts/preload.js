// 分段滚动根容器或内部主滚动容器，触发懒加载，并恢复原始滚动位置
// 注意：此函数通过 fn.toString() 注入目标页面执行，内部禁止引用外部闭包变量。
async function w2pPreloadContent() {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  const rootScroller = document.scrollingElement || document.documentElement;
  let scroller = rootScroller;
  let maxRange = rootScroller.scrollHeight - rootScroller.clientHeight;

  // 根容器不可滚动，或存在可滚动高度更大的内部主滚动容器时，选取内部容器
  for (const el of document.querySelectorAll("*")) {
    if (el.scrollHeight - el.clientHeight <= 50) continue;
    const cs = getComputedStyle(el);
    if (cs.overflowY !== "auto" && cs.overflowY !== "scroll") continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < vw * 0.4 || rect.height < vh * 0.4) continue;
    const range = el.scrollHeight - el.clientHeight;
    if (range > 50 && range > maxRange) {
      scroller = el;
      maxRange = range;
    }
  }

  const startTop = scroller.scrollTop;
  const step = Math.max(Math.round((scroller.clientHeight || vh) * 0.8), 200);
  for (let i = 0; i < 80; i++) {
    const maxTop = scroller.scrollHeight - scroller.clientHeight;
    if (scroller.scrollTop >= maxTop - 2) break;
    scroller.scrollTop = Math.min(scroller.scrollTop + step, maxTop);
    await sleep(120);
  }
  scroller.scrollTop = startTop;
  await sleep(100);

  // 对未加载完成的懒加载图片主动触发加载
  for (const img of document.querySelectorAll('img[loading="lazy"]')) {
    if (!img.complete) img.loading = "eager";
  }

  const fontsReady = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  await Promise.race([fontsReady, sleep(3000)]);

  const pendingImages = Array.from(document.images).filter((img) => !img.complete);
  await Promise.race([
    Promise.all(pendingImages.map((img) => new Promise((resolve) => {
      img.addEventListener("load", resolve, { once: true });
      img.addEventListener("error", resolve, { once: true });
    }))),
    sleep(4000)
  ]);
  await sleep(100);
  return true;
}
