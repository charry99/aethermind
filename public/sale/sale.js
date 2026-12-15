'use strict';
const $ = id => document.getElementById(id);
function summary() {
  return 'AETHERMIND NEXUS commercial inquiry\nName/company: ' + $('oName').value +
    '\nOffer: ' + $('oOffer').value + '\nTerms: ' + $('oTerms').value +
    '\nNote: staging product, $0 revenue, no claimed users, transfer after cleared escrow payment.';
}
try {
  const d = JSON.parse(localStorage.getItem('am_sale_draft') || '{}');
  if (d.name) $('oName').value = d.name;
  if (d.offer) $('oOffer').value = d.offer;
  if (d.terms) $('oTerms').value = d.terms;
} catch (e) { /* local draft only */ }
['oName', 'oOffer', 'oTerms'].forEach(id => $(id).addEventListener('input', () => {
  localStorage.setItem('am_sale_draft', JSON.stringify({ name: $('oName').value, offer: $('oOffer').value, terms: $('oTerms').value }));
}));
$('oCompose').addEventListener('click', () => {
  location.href = 'mailto:alexagent690@gmail.com?subject=' + encodeURIComponent('AETHERMIND NEXUS offer') + '&body=' + encodeURIComponent(summary());
  $('oMsg').textContent = 'Email draft opened in your mail client. Nothing was sent automatically.';
});
$('oCopy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(summary()); $('oMsg').textContent = 'Offer summary copied.'; }
  catch (e) { $('oMsg').textContent = summary(); }
});
