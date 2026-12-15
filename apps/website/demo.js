// @ts-check
class TunjukDemo extends HTMLElement {
  disconnect = () => {};

  disconnectedCallback() {
    this.disconnect();
  }

  connectedCallback() {
    const root = this.shadowRoot;
    if (!root) return;

    /** @param {string} selector */
    const find = (selector) => {
      const node = root.querySelector(selector);
      if (!(node instanceof HTMLElement)) throw new Error(`Missing demo element ${selector}`);
      return node;
    };
    const canvas = find(".canvas");
    const cursor = root.querySelector(".cursor");
    const add = root.querySelector(".add");
    const copy = root.querySelector(".copy");
    if (!(
      cursor instanceof SVGElement &&
      add instanceof HTMLButtonElement &&
      copy instanceof HTMLButtonElement
    ))
      return;
    const play = find(".play");
    const panel = find(".panel");
    const toast = find(".toast");
    const comment = find(".comment");
    const caption = find(".selection b");
    const selector = find(".selection span");
    const count = find(".count");
    const number = find(".slot sup");
    const copyLabel = find(".copy span");
    const range = find(".range");
    const chart = find(".chart");
    const views = find("article + article");
    if (!views.querySelector(".chart")) views.append(chart.cloneNode(true));

    /** @param {HTMLElement} target @param {string} rowSelector @param {number} start @param {number} save */
    const annotation = (target, rowSelector, start, save) => {
      const row = find(rowSelector);
      const shot = row.querySelector(".shot");
      if (shot && !shot.querySelector("[data-tag]")) shot.append(target.cloneNode(true));
      return {
        target,
        row,
        start,
        save,
        text: row.querySelector("code + span")?.textContent ?? "",
        path: row.querySelector("code")?.textContent ?? "",
      };
    };
    const annotations = [
      annotation(range, ".tools + .row", 700, 3600),
      annotation(chart, ".row + .row", 5200, 8600),
    ];
    const duration = 14000;
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    let elapsed = 0;
    let frame = 0;
    let paused = false;
    let previous = 0;
    let lastStage = -1;

    const render = () => {
      const active = annotations.find((item) => elapsed >= item.start && elapsed < item.save);
      const saved = annotations.filter((item) => elapsed >= item.save).length;
      const copied = elapsed >= 11700;
      const stage = copied ? 5 : saved * 2 + Number(Boolean(active));
      if (stage !== lastStage) {
        lastStage = stage;
        for (const item of annotations) {
          item.row.hidden = elapsed < item.save;
          item.target.classList.toggle("active", item === active);
          item.target.classList.toggle("saved", !copied && !item.row.hidden);
        }
        panel.hidden = copied;
        toast.hidden = !copied;
        cursor.style.visibility = copied ? "hidden" : "visible";
        count.textContent = String(saved);
        number.textContent = String(saved + 1);
        caption.textContent = active ? "1 element selected" : "Select an element or drag an area";
        selector.classList.toggle("selected", Boolean(active));
        selector.textContent = active?.path ?? "Shift-click adds more.";

        add.disabled = !active;
        copy.disabled = !saved && !active;
        copyLabel.textContent = saved + Number(Boolean(active)) === 2 ? "Copy all 2" : "Copy";
      }
      const letters = active ? Math.max(0, Math.floor((elapsed - active.start - 250) / 55)) : 0;
      const text = active?.text.slice(0, letters) ?? "";
      if (comment.textContent !== text) comment.textContent = text;
      if (copied) return;

      const bounds = canvas.getBoundingClientRect();
      const scale = bounds.width / canvas.offsetWidth;
      let x = 165,
        y = 298;
      /** @param {Element} target @param {number} arrival */
      const move = (target, arrival) => {
        const fraction = Math.min(1, Math.max(0, 1 + (elapsed - arrival) / 600));
        if (!fraction) return;
        const ease = motion.matches ? Math.floor(fraction) : (1 - Math.cos(Math.PI * fraction)) / 2;
        const box = target.getBoundingClientRect();
        x += ((box.left + box.width / 2 - bounds.left) / scale - x) * ease;
        y += ((box.top + box.height / 2 - bounds.top) / scale - y) * ease;
      };
      for (const item of annotations) {
        move(item.target, item.start);
        move(add, item.save);
      }
      move(copy, 11200);
      cursor.style.transform = `translate(${x}px, ${y}px)`;
    };

    const pause = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      play.setAttribute("aria-label", elapsed === duration ? "Replay demo" : "Play demo");
    };
    /** @param {number} now */
    const tick = (now) => {
      elapsed = Math.min(duration, elapsed + Math.max(0, now - previous));
      if (elapsed === duration && !motion.matches) elapsed = 0;
      previous = now;
      render();
      if (elapsed === duration) pause();
      else frame = requestAnimationFrame(tick);
    };
    const start = () => {
      paused = false;
      if (frame) return;
      if (elapsed === duration) elapsed = 0;
      previous = performance.now();
      play.setAttribute("aria-label", "Pause demo");
      frame = requestAnimationFrame(tick);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) pause();
          else if (entry.intersectionRatio >= 0.5 && !paused && !motion.matches) start();
        }
      },
      { threshold: [0, 0.5] },
    );
    play.onclick = () => {
      if (!frame) return start();
      paused = true;
      pause();
    };
    const watch = document.querySelector('.actions a[href="#demo"]');
    watch?.addEventListener("click", start);
    const resize = new ResizeObserver(() => {
      canvas.style.transform = `scale(${this.clientWidth / canvas.offsetWidth})`;
      render();
    });
    resize.observe(this);
    this.disconnect = () => {
      pause();
      observer.disconnect();
      resize.disconnect();
      watch?.removeEventListener("click", start);
    };
    observer.observe(this);
    render();
  }
}
customElements.define("tunjuk-demo", TunjukDemo);
