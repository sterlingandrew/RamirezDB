import { supabase } from '../supabase.js';
import { currentProfile } from '../auth.js';
import { renderShell } from '../shell.js';
import { species } from '../format.js';

// Public statistics. No sign-in: public_stats() (0011) is the one function
// anon may call, and it returns only approved aggregates. Counts under 5 come
// back as null with suppressed: true and are shown as "<5".

const fmt = (n) => Number(n).toLocaleString();
const count = (c) => (c.suppressed ? '<5' : fmt(c.count));

const profile = await currentProfile();
renderShell(profile);
// The request-access card is for guests only; anyone signed in already has an
// account (or a request waiting).
document.getElementById('guest-cta').hidden = Boolean(profile);

const statusEl = document.getElementById('status');
const { data, error } = await supabase.rpc('public_stats');

if (error || !data) {
  statusEl.textContent = 'The statistics could not be loaded. Please try again later.';
} else {
  render(data);
  statusEl.hidden = true;
}


function render(stats) {
  document.getElementById('total').textContent = `${fmt(stats.total)} samples`;
  document.getElementById('updated').textContent = stats.updated_on
    ? `Last updated ${new Date(stats.updated_on + 'T00:00:00').toLocaleDateString(undefined, { dateStyle: 'long' })}.`
    : '';
  document.getElementById('headline').hidden = false;

  const host = document.getElementById('species');
  host.replaceChildren(...stats.species.map((sp) => {
    const card = document.createElement('section');
    card.className = 'card';
    const h = document.createElement('h2');
    h.textContent = species(sp.code);
    const n = document.createElement('span');
    n.className = 'hint';
    n.textContent = ` · ${count(sp)} sample${sp.count === 1 ? '' : 's'}`;
    h.append(n);
    card.append(h);

    if (!sp.bins.length) {
      card.append(Object.assign(document.createElement('p'), {
        className: 'hint', textContent: 'No size measurements published for this species.',
      }));
      return card;
    }

    // Bars are scaled to this species' largest bin, as CSS widths.
    const max = Math.max(5, ...sp.bins.map((b) => b.count ?? 0));
    const list = document.createElement('dl');
    list.className = 'bars';
    list.setAttribute('aria-label', `${species(sp.code)}: samples by SCL, ${stats.bin_cm} cm bins`);
    // Empty bins between the smallest and largest come back missing; show
    // them as 0 so the bars read as a continuous scale. A 0 singles out no one.
    const bins = [];
    const byFrom = new Map(sp.bins.map((b) => [b.from, b]));
    const step = stats.bin_cm;
    for (let f = sp.bins[0].from; f <= sp.bins[sp.bins.length - 1].from; f += step) {
      bins.push(byFrom.get(f) ?? { from: f, to: f + step, count: 0, suppressed: false });
    }
    for (const b of bins) {
      const dt = document.createElement('dt');
      dt.textContent = `${b.from}–${b.to} cm`;
      const dd = document.createElement('dd');
      const bar = document.createElement('span');
      bar.className = b.suppressed ? 'bar bar-suppressed' : 'bar';
      // A suppressed cell gets a fixed hatched stub, so its width hints at no value.
      if (!b.suppressed) bar.style.width = `${(b.count / max) * 100}%`;
      const label = document.createElement('span');
      label.className = 'bar-value';
      label.textContent = count(b);
      dd.append(bar, label);
      list.append(dt, dd);
    }
    const cap = document.createElement('p');
    cap.className = 'hint';
    cap.textContent = `Straight carapace length at stranding, in ${stats.bin_cm} cm bins. Samples without a measurement aren't shown in the bars.`;
    card.append(list, cap);
    return card;
  }));
}
