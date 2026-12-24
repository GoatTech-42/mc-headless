'use strict';

function createInventoryWorkspace(_send, _refresh, preview) {
  const get = id => document.getElementById(id);
  const groups = [
    { id: 'equipment-slots', slots: [5, 6, 7, 8, 45], width: 5 },
    { id: 'craft-slots', slots: [1, 2, 3, 4, 0], width: 5 },
    { id: 'storage-slots', slots: Array.from({ length: 27 }, (_, i) => i + 9), width: 9 },
    { id: 'hotbar-slots', slots: Array.from({ length: 9 }, (_, i) => i + 36), width: 9 },
  ];
  const labels = ['Crafting result', 'Crafting top left', 'Crafting top right', 'Crafting bottom left', 'Crafting bottom right',
    'Helmet', 'Chestplate', 'Leggings', 'Boots'];
  const labelFor = slot => labels[slot] ?? (slot === 45 ? 'Offhand' : slot >= 36 ? `Hotbar ${slot - 35}` : `Slot ${slot - 8}`);
  const buttons = new Map();
  let snapshot;
  let client;
  let inspected;

  function keydown(event, group, index) {
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -group.width, ArrowDown: group.width };
    const offset = offsets[event.key];
    if (offset === undefined) return;
    const next = group.slots[index + offset];
    if (next === undefined) return;
    event.preventDefault();
    buttons.get(next).button.focus();
  }

  for (const group of groups) {
    const parent = get(group.id);
    for (const [index, slot] of group.slots.entries()) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'inventory-slot';
      button.tabIndex = index === 0 ? 0 : -1;
      const shorthand = document.createElement('span');
      shorthand.className = 'inventory-mark';
      shorthand.setAttribute('aria-hidden', 'true');
      const count = document.createElement('span');
      count.className = 'inventory-count';
      count.setAttribute('aria-hidden', 'true');
      const anchor = document.createElement('span');
      anchor.className = 'inventory-slot-label';
      anchor.setAttribute('aria-hidden', 'true');
      anchor.textContent = slot >= 36 && slot <= 44 ? String(slot - 35) :
        ({ 0: 'Result', 5: 'Head', 6: 'Chest', 7: 'Legs', 8: 'Feet', 45: 'Offhand' })[slot] ?? '';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.classList.add('inventory-icon');
      const glyph = document.createElementNS(svg.namespaceURI, 'use');
      svg.append(glyph);
      button.append(svg, shorthand, count, anchor);
      buttons.set(slot, { button, shorthand, count, svg, glyph });
      button.addEventListener('focus', () => {
        for (const member of group.slots) buttons.get(member).button.tabIndex = member === slot ? 0 : -1;
        inspected = slot;
        paintInspection();
      });
      button.addEventListener('keydown', event => keydown(event, group, index));
      button.addEventListener('pointerenter', () => {
        if (!snapshot || client?.engine!=='rendered') return;
        inspected=slot; paintInspection();
      });
      button.addEventListener('click', () => { if (snapshot) { inspected=slot; paintInspection(); } });
      parent.append(button);
    }
  }

  function expirationStatus(stack, now=Date.now()) {
    if (!Number.isSafeInteger(stack?.expiresAt)) return null;
    const remaining=stack.expiresAt-now;
    if (remaining>=3_600_000) return null;
    if (remaining<=0) return {label:`${stack.name} expired`,expired:true};
    return {label:`${stack.name} expires in ${remaining<60_000?'under a minute':Math.ceil(remaining/60_000)+' min'}`,expired:false};
  }

  function paintAxeAlert() {
    const node=get('axe-expiry-alert');
    const stack=client?.engine==='rendered'&&snapshot?.slots?.[36+snapshot.selected];
    const expiry=expirationStatus(stack);
    node.hidden=!expiry;
    if(expiry&&node.textContent!==expiry.label)node.textContent=expiry.label;
  }

  function paintInspection() {
    const detail = get('inventory-inspect');
    detail.hidden = inspected === undefined || !snapshot;
    const stack = snapshot?.slots?.[inspected];
    if (detail.hidden) return;
    if (client?.engine!=='rendered') {
      detail.textContent=stack?`${labelFor(inspected)} · ${stack.name} ×${stack.count}`:`${labelFor(inspected)} · Empty`;
      return;
    }
    const selected=inspected===36+snapshot.selected;
    const heading=document.createElement('strong'); heading.textContent=stack?.name??'Empty slot';
    const facts=document.createElement('span');
    facts.textContent=[labelFor(inspected),selected?'Selected':null,stack?`Count ${stack.count}`:null,stack?.id].filter(Boolean).join(' · ');
    const elements=[heading,facts];
    if(Number.isSafeInteger(stack?.maxDurability)) {
      const durability=document.createElement('span');
      durability.textContent=`Durability ${stack.durability.toLocaleString()} / ${stack.maxDurability.toLocaleString()}`;
      elements.push(durability);
    }
    if(stack?.tooltip?.length) {
      const tooltip=document.createElement('ul'); tooltip.className='inventory-lore';
      for(const line of stack.tooltip) {
        const row=document.createElement('li'); row.textContent=line; tooltip.append(row);
      }
      elements.push(tooltip);
    }
    if(Number.isSafeInteger(stack?.expiresAt)) {
      const expires=document.createElement('time'); expires.dateTime=new Date(stack.expiresAt).toISOString();
      expires.textContent=`Expiry: ${new Date(stack.expiresAt).toLocaleString()}`;
      elements.push(expires);
    }
    detail.replaceChildren(...elements);
  }

  function paint() {
    paintAxeAlert();
    get('inventory-access').textContent = snapshot && client?.engine==='rendered' ? 'Live · Read only' : 'Read only';
    get('inventory-notice').hidden = !snapshot || client?.inWorld !== false;
    get('inventory-hint').textContent = preview ? 'Preview inventory.'
      : !snapshot ? 'Start the client and join a world to see its inventory.'
        : 'Hover, tap, or focus a slot to see its item details.';
    for (const [slot, { button, shorthand, count, svg, glyph }] of buttons) {
      const stack = snapshot?.slots?.[slot];
      const selected = slot === 36 + snapshot?.selected;
      const description = `${labelFor(slot)}: ${stack ? `${stack.name}, ${stack.count}` : 'empty'}${selected ? ', selected' : ''}`;
      button.title = description;
      button.setAttribute('aria-label', description);
      button.setAttribute('aria-disabled', String(!snapshot));
      button.classList.toggle('selected', selected);
      button.classList.toggle('filled', Boolean(stack));
      const kind = String(stack?.id ?? '').split(':').at(-1);
      const icon = kind.endsWith('_helmet') || kind === 'shield' ? 'shield'
        : kind.endsWith('_chestplate') || kind.endsWith('_leggings') ? 'shirt'
          : kind.endsWith('_boots') ? 'footprints' : kind.endsWith('_pickaxe') ? 'pickaxe'
            : kind.endsWith('_sword') ? 'swords' : /bread|wheat|carrot/.test(kind) ? 'wheat'
              : /ingot|planks/.test(kind) ? 'layers' : 'box';
      svg.toggleAttribute('hidden', !stack);
      glyph.setAttribute('href', `#station-icon-${icon}`);
      shorthand.textContent = stack?.name ?? '';
      shorthand.classList.add('visually-hidden');
      count.textContent = stack && stack.count > 1 ? String(stack.count) : '';
    }
    paintInspection();
  }

  return {
    update(next, inventory) {
      if (client?.id !== next?.id) {
        snapshot = undefined;
        inspected = undefined;
      }
      client = next;
      get('inventory-client').textContent = client?.name ?? 'Select a Minecraft client.';
      if (!inventory || !snapshot || inventory.revision >= snapshot.revision) snapshot = inventory;
      paint();
    },
  };
}
