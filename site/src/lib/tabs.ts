export function initTabs(root: HTMLElement) {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[role=tab]')];
  const list = root.querySelector<HTMLElement>('[role=tablist]')!;
  if (list.getAttribute('aria-orientation') === 'vertical') {
    const wide = matchMedia('(min-width: 1024px)');
    const orient = () => list.setAttribute('aria-orientation', wide.matches ? 'vertical' : 'horizontal');
    orient();
    wide.addEventListener('change', orient);
  }
  const select = (index: number) => {
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(i === index));
      tab.tabIndex = i === index ? 0 : -1;
      document.getElementById(tab.getAttribute('aria-controls')!)!.hidden = i !== index;
    });
  };
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => select(i));
    tab.addEventListener('keydown', (event) => {
      const vertical = list.getAttribute('aria-orientation') === 'vertical';
      const next = {
        [vertical ? 'ArrowDown' : 'ArrowRight']: i + 1,
        [vertical ? 'ArrowUp' : 'ArrowLeft']: i - 1,
        Home: 0,
        End: tabs.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      const index = (next + tabs.length) % tabs.length;
      select(index);
      tabs[index].focus();
    });
  });
}
