/* global S */
// Optional portal features, each behind its own server setting (read from /api/features at sign-in):
//   MANUAL_BATCH_ENABLED  - "Create batch" for makers (batch-create.js)
//   DASHBOARDS_ENABLED    - one dashboard per role (dashboards.js)
//   REPORTS_ENABLED       - "Download report" on dashboards and lists (dashboards.js)
//   PAGE_DASHBOARDS_ENABLED - a dashboard strip on the main pages (page-dashboards.js)
//   AUDIT_LOG_UI_ENABLED  - the Audit log page and bill or batch timelines (audit-log.js)
// With all three off nothing is added and the portal works as before.
(function () {
  const views = [];
  const navAdds = [];
  let done = false;
  window.PortalExtras = {
    // A page: [regex on the hash, view function, feature name].
    view(re, fn, feature) { views.push([re, fn, feature]); },
    // A sidebar link for some roles: { roles, feature, link: [hash, label, icon], after (hash), first (bool) }.
    navItem(item) { navAdds.push(item); },
    views() { return views.filter(([, , f]) => S.features && S.features[f]).map(([re, fn]) => [re, fn]); },
    nav(NAV) {
      if (done) return;
      done = true;
      for (const it of navAdds) {
        if (!S.features || !S.features[it.feature]) continue;
        for (const role of it.roles) {
          const list = NAV[role];
          if (!list) continue;
          if (it.first) { list.unshift(it.link); continue; }
          const at = list.findIndex(e => Array.isArray(e) && e[0] === it.after);
          list.splice(at >= 0 ? at + 1 : list.length, 0, it.link);
        }
      }
    },
  };
})();
