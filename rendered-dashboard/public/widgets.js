'use strict';

function createClientWidgets(root) {
  const element = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const svg = (tag, attributes) => {
    const node = document.createElementNS(svgNamespace, tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    return node;
  };
  const multiplier = { K: 1e3, M: 1e6, B: 1e9, T: 1e12 };
  const amountNumber = amount => {
    const match = typeof amount === 'string' && /^\$((?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?)([KMBT]?)$/.exec(amount);
    return match ? Number(match[1].replaceAll(',', '')) * (multiplier[match[2]] ?? 1) : NaN;
  };
  const timeText = time => new Date(time).toLocaleTimeString();
  function drawBalanceGraph(plot, caption, entries, startedAt) {
    const series = entries.map(({ amount, time }) => ({ value: amountNumber(amount), time }))
      .filter(({ value, time }) => Number.isFinite(value) && Number.isFinite(time))
      .sort((a, b) => a.time - b.time);
    const first = series[0], last = series.at(-1);
    plot.hidden = !first;
    if (!first) {
      plot.replaceChildren();
      caption.textContent = startedAt ? `AFK started ${timeText(startedAt)}. No observed balance yet.` : 'No balance samples yet.';
      return;
    }
    const left = 13, right = 307, top = 12, bottom = 84;
    const min = Math.min(...series.map(point => point.value));
    const max = Math.max(...series.map(point => point.value));
    const position = (value, start, end, low, high) => high === low ? (start + end) / 2
      : start + (end - start) * ((value - low) / (high - low));
    const origin=Number.isSafeInteger(startedAt) && startedAt<=first.time ? startedAt : first.time;
    const points = series.map(({ time, value }) => [position(time, left, right, origin, last.time),
      position(value, bottom - 8, top + 8, min, max)]);
    const grid = `M${left} ${top}H${right} M${left} 36H${right} M${left} 60H${right} M${left} ${bottom}H${right}`
      + [left, 86.5, 160, 233.5, right].map(x => ` M${x} ${top}V${bottom}`).join('');
    plot.replaceChildren(svg('path', { d: grid, class: 'balance-graph-grid' }));
    if (points.length > 1) plot.append(svg('polyline', { points: points.map(point => point.join(',')).join(' '), class: 'balance-graph-line' }));
    for (const [cx, cy] of points) plot.append(svg('circle', { cx, cy, r: 2.25, class: 'balance-graph-point' }));
    caption.textContent = points.length === 1 ? `1 observed balance · ${timeText(first.time)}`
      : `${points.length} observed balances · ${timeText(origin)} to ${timeText(last.time)}`;
  }
  const definitions = [{
    id: 'donut-money', title: 'DonutSMP balance', available: data => Boolean(data?.donutBalance),
    options: [{ key: 'history', label: 'History rows', allowed: [3, 6, 12], initial: 6 }],
    mount(body) {
      const amount = element('p');
      const status = element('p', '', 'muted');
      const rate = element('p', '', 'muted balance-rate');
      const runFacts = element('p', '', 'muted balance-run-facts');
      rate.title='Average net change per hour using the first and latest observed balances; game display values are rounded.';
      const perHour=new Intl.NumberFormat(undefined,{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
      const details = element('details');
      const history = element('ol');
      const graph = element('figure', '', 'balance-graph');
      const plot = svg('svg', { viewBox: '0 0 320 96', 'aria-hidden': 'true', class: 'balance-graph-plot' });
      const caption = element('figcaption', '', 'balance-graph-caption');
      graph.append(plot, caption);
      amount.id = 'donut-balance';
      details.append(element('summary', 'Observed balances'), history);
      const reading = element('div', '', 'balance-reading');
      reading.append(amount, status, rate, runFacts);
      body.append(reading, element('h3', 'Balance history', 'balance-graph-title'), graph, details);
      let previous;
      return (data, settings) => {
        const model=data?.donutBalance;
        const fromAfk=model?.mode==='afk';
        const all=model?.history??[];
        const entries=all.slice(0,settings.history);
        const signature = JSON.stringify([entries,fromAfk?model:null]);
        if (signature === previous) return;
        previous = signature;
        const latest = entries[0];
        amount.hidden = !latest;
        amount.textContent = latest?.amount ?? '';
        status.textContent = fromAfk
          ? model.active ? (latest ? `AFK since ${timeText(model.startedAt)} · updated ${timeText(latest.time)}` : 'AFK is active. Waiting for the first observed balance.')
            : latest ? `Last AFK result · observed ${new Date(latest.time).toLocaleString()}` : 'No AFK results yet.'
          : latest ? `Last observed at ${timeText(latest.time)}.` : 'Waiting for a balance on the DonutSMP scoreboard.';
        rate.hidden = !fromAfk;
        rate.textContent = !fromAfk ? '' : Number.isFinite(model.perHour) ? `≈ ${perHour.format(model.perHour)}/hr average`
          : (latest ? 'Hourly rate needs at least one minute of samples.' : '');
        const begin=all.at(-1);
        const gain=fromAfk && latest && begin ? amountNumber(latest.amount)-amountNumber(begin.amount):null;
        const observed=fromAfk && latest && Number.isFinite(model.startedAt)? Math.max(0,Math.floor((latest.time-model.startedAt)/60000)):null;
        runFacts.hidden=!Number.isFinite(gain) || all.length<2;
        runFacts.textContent=runFacts.hidden?'':`${gain>=0?'+':''}${perHour.format(gain)} net · ${all.length} samples · ${observed||'<1'} min observed`;
        drawBalanceGraph(plot, caption, fromAfk?all:entries, fromAfk?model.startedAt:null);
        details.hidden = !latest;
        if (!latest) details.open = false;
        history.replaceChildren(...entries.map(({ amount, time }) => {
          const row = element('li');
          const timestamp = element('time', new Date(time).toLocaleTimeString());
          row.append(timestamp, element('strong', amount));
          return row;
        }));
      };
    },
  }];

  let data;
  const cards = definitions.map(({ id, title, available, options, mount }) => {
    const card = element('section', '', 'player-panel client-widget');
    card.id = id;
    const header = element('header');
    const heading = element('h2', title);
    heading.id = `${id}-title`;
    card.setAttribute('aria-labelledby', heading.id);
    header.append(heading);
    const body = element('div', '', 'widget-body');
    const render = mount(body);
    const settings = {};
    if (options.length) {
      const panel = element('div', '', 'widget-settings');
      for (const { key, label, allowed, initial } of options) {
        const storageKey = `hmc.widget.${id}.${key}`;
        const picker = element('select');
        const field = element('label', label);
        let saved;
        try { saved = Number(localStorage.getItem(storageKey)); } catch { /* Settings can stay tab-local. */ }
        settings[key] = allowed.includes(saved) ? saved : initial;
        picker.replaceChildren(...allowed.map(value => new Option(String(value), String(value))));
        picker.value = settings[key];
        picker.addEventListener('change', () => {
          const value = Number(picker.value);
          if (!allowed.includes(value)) return;
          settings[key] = value;
          try { localStorage.setItem(storageKey, String(value)); } catch { /* Settings can stay tab-local. */ }
          render(data, settings);
        });
        field.append(picker);
        panel.append(field);
      }
      body.prepend(panel);
    }
    card.append(header, body);
    root.append(card);
    return { card, available, render, settings };
  });
  return {
    update(next) {
      data = next;
      let visible = false;
      for (const { card, available, render, settings } of cards) {
        card.hidden = !available(data);
        visible ||= !card.hidden;
        render(card.hidden ? null : data, settings);
      }
      root.hidden = !visible;
    },
  };
}
