// Real SMS and email to real phones and inboxes (filled in by Step 3 and Step 4).
// PHYSICAL_DEVICE_MAP="231555000001=+231770000000,89898989=+231880000000": a demo number and the real phone it stands for.
function deviceMap() {
  const out = {};
  for (const pair of String(process.env.PHYSICAL_DEVICE_MAP || '').split(',')) {
    const [demo, real] = pair.split('=').map(x => String(x || '').replace(/[\s-]/g, ''));
    if (/^\+?\d{6,15}$/.test(demo) && /^\+\d{8,15}$/.test(real)) out[demo.replace(/^\+/, '')] = real;
  }
  return out;
}
module.exports = { deviceMap };
