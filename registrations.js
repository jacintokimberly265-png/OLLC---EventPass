const REGISTRATIONS = [
  { id:"REG-1042", name:"Isabelle Cruz", section:"BSIT 3-A", event:"ML Tournament 2026", date:"Jul 21, 2026", ticket:"TKT-88213", status:"confirmed" },
  { id:"REG-1041", name:"Marco Villanueva", section:"BSCS 2-B", event:"Battle of the Bands", date:"Jul 21, 2026", ticket:"TKT-88212", status:"confirmed" },
  { id:"REG-1040", name:"Angela Reyes", section:"BSA 4-C", event:"Dance Competition — World of Dance", date:"Jul 20, 2026", ticket:"TKT-88198", status:"pending" },
  { id:"REG-1039", name:"Kian Dela Torre", section:"BSIT 1-D", event:"Mr & Ms OLLC 2026", date:"Jul 20, 2026", ticket:"TKT-88197", status:"cancelled" },
  { id:"REG-1038", name:"Samantha Ong", section:"BSBA 3-A", event:"ML Tournament 2026", date:"Jul 19, 2026", ticket:"TKT-88176", status:"confirmed" },
  { id:"REG-1037", name:"Rafael Santos", section:"BSCS 2-A", event:"Battle of the Bands", date:"Jul 19, 2026", ticket:"TKT-88174", status:"pending" },
  { id:"REG-1036", name:"Nicole Bautista", section:"BSIT 4-B", event:"Tawag ng Tanghalan OLLC", date:"Jul 18, 2026", ticket:"TKT-88160", status:"confirmed" },
  { id:"REG-1035", name:"Josh Fernandez", section:"BSA 1-C", event:"Film Festival OLLC", date:"Jul 18, 2026", ticket:"TKT-88155", status:"confirmed" },
  { id:"REG-1034", name:"Trisha Ramos", section:"BSBA 2-D", event:"Dance Competition — World of Dance", date:"Jul 17, 2026", ticket:"TKT-88140", status:"pending" },
  { id:"REG-1033", name:"Dominic Aquino", section:"BSIT 3-C", event:"ML Tournament 2026", date:"Jul 17, 2026", ticket:"TKT-88132", status:"cancelled" },
];

let activeFilter = "all";
let query = "";

const tbody = document.getElementById("table-body");
const selectAll = document.getElementById("select-all");

function initials(name){
  return name.split(" ").map(n => n[0]).slice(0,2).join("");
}

function badge(status){
  const map = {
    confirmed: "Confirmed",
    pending: "Pending",
    cancelled: "Cancelled"
  };
  return `<span class="badge ${status}"><span class="dot"></span>${map[status]}</span>`;
}

function actionButtons(r){
  let extra = "";
  if(r.status === "pending"){
    extra = `
      <button class="action-btn approve" title="Approve" onclick="setStatus('${r.id}','confirmed')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
      <button class="action-btn reject" title="Reject" onclick="setStatus('${r.id}','cancelled')">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </button>`;
  }
  return `
    ${extra}
    <button class="action-btn" title="View">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>
    </button>`;
}

function render(){
  const filtered = REGISTRATIONS.filter(r => {
    const matchesFilter = activeFilter === "all" || r.status === activeFilter;
    const q = query.toLowerCase().trim();
    const matchesQuery = !q ||
      r.name.toLowerCase().includes(q) ||
      r.ticket.toLowerCase().includes(q) ||
      r.id.toLowerCase().includes(q);
    return matchesFilter && matchesQuery;
  });

  if(filtered.length === 0){
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No registrations match these filters.</td></tr>`;
  } else {
    tbody.innerHTML = filtered.map(r => `
      <tr>
        <td><input type="checkbox" class="row-check" data-id="${r.id}"></td>
        <td>
          <div class="student">
            <div class="student-avatar">${initials(r.name)}</div>
            <div>
              <div class="student-name">${r.name}</div>
              <div class="student-sub">${r.section}</div>
            </div>
          </div>
        </td>
        <td class="event-name">${r.event}</td>
        <td class="date-cell">${r.date}</td>
        <td class="ticket">${r.ticket}</td>
        <td>${badge(r.status)}</td>
        <td><div class="actions">${actionButtons(r)}</div></td>
      </tr>
    `).join("");
  }

  updateStats();
  selectAll.checked = false;
}

function updateStats(){
  const counts = { confirmed:0, pending:0, cancelled:0 };
  REGISTRATIONS.forEach(r => counts[r.status]++);
  document.getElementById("stat-total").textContent = REGISTRATIONS.length;
  document.getElementById("stat-confirmed").textContent = counts.confirmed;
  document.getElementById("stat-pending").textContent = counts.pending;
  document.getElementById("stat-cancelled").textContent = counts.cancelled;
}

function setStatus(id, status){
  const r = REGISTRATIONS.find(x => x.id === id);
  if(r){ r.status = status; render(); }
}
window.setStatus = setStatus;

document.getElementById("filter-pills").addEventListener("click", e => {
  const btn = e.target.closest(".pill");
  if(!btn) return;
  document.querySelectorAll(".pill").forEach(p => p.classList.remove("active"));
  btn.classList.add("active");
  activeFilter = btn.dataset.status;
  render();
});

document.getElementById("search-input").addEventListener("input", e => {
  query = e.target.value;
  render();
});

selectAll.addEventListener("change", e => {
  document.querySelectorAll(".row-check").forEach(cb => cb.checked = e.target.checked);
});

document.getElementById("export-btn").addEventListener("click", () => {
  const header = "ID,Name,Section,Event,Date,Ticket,Status\n";
  const rows = REGISTRATIONS.map(r =>
    [r.id, r.name, r.section, r.event, r.date, r.ticket, r.status].join(",")
  ).join("\n");
  const blob = new Blob([header + rows], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "registrations.csv";
  a.click();
  URL.revokeObjectURL(url);
});

render();

// --- Sidebar navigation fix ---
// Placeholder links (no real page yet) shouldn't jump the page.
// Real links (Dashboard, Events) navigate normally; this just keeps
// the "active" highlight responsive instead of relying on reloads.
const sidebarLinks = document.querySelectorAll('.nav-item');
sidebarLinks.forEach(link => {
  link.addEventListener('click', (e) => {
    const href = link.getAttribute('href');
    if (!href || href === '#' || href.startsWith('javascript:')) {
      e.preventDefault();
    }
    sidebarLinks.forEach(l => l.classList.remove('active'));
    link.classList.add('active');
  });
});