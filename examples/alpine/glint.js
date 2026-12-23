// Alpine / Build the landscape locally, including after SPA navigation.
function alpine() {
  const root = document.querySelector('#glint-root[data-frame="default"]');
  const title = root?.querySelector('.page-header .article-title');
  const article = root?.querySelector('.center > article');
  if (!title || !article) return;

  if (!title.parentElement.querySelector('.alpine-sky')) {
    const sky = document.createElement('div');
    sky.className = 'alpine-sky';
    sky.setAttribute('aria-hidden', 'true');
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 800 220');
    svg.setAttribute('preserveAspectRatio', 'none');
    function ridge(fill, d) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('fill', fill);
      path.setAttribute('d', d);
      svg.append(path);
    }
    ridge('#87b4a1', 'M0 115L90 56 130 95 222 22 269 63 288 56 382 122 489 68 572 132 685 86 800 139V220H0Z');
    ridge('#f4f3de', 'M165 67L222 22 269 63 238 49 244 62 217 45 201 60 205 48Z');
    ridge('#589989', 'M0 70L140 133 187 114 345 160 476 115 502 126 560 104 656 144 800 57V220H0Z');
    ridge('#297767', 'M0 132Q105 85 281 167T584 162L800 102V220H0Z');
    ridge('#125646', 'M0 170Q120 164 280 201T650 158L800 131V220H0Z');
    let trees = '';
    for (let x = 0; x < 810; x += 7) {
      const y = 215 - 55 * Math.pow(Math.abs(x - 385) / 410, 2);
      const h = (0.3 + Math.abs(Math.sin(x * 17))) * (225 - y);
      trees += 'M' + x + ' ' + (y - h) + 'l-8 ' + h + 'v80h16v-80Z';
    }
    ridge('#073d35', trees);
    sky.append(svg);
    title.before(sky);
  }
  if (!article.querySelector('.alpine-top')) {
    const back = document.createElement('button');
    back.className = 'alpine-top';
    back.type = 'button';
    back.textContent = '↑  Back to top';
    back.onclick = () => window.scrollTo({ top: 0, behavior: 'instant' });
    article.append(back);
  }
}
document.addEventListener('nav', alpine);
alpine();
