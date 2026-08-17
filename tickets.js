const TICKETS = [
  { id:"TKT-88213", holder:"Isabelle Cruz", section:"BSIT 3-A", event:"ML Tournament 2026", type:"General", price:150, status:"used" },
  { id:"TKT-88212", holder:"Marco Villanueva", section:"BSCS 2-B", event:"Battle of the Bands", type:"VIP", price:350, status:"valid" },
  { id:"TKT-88198", holder:"Angela Reyes", section:"BSA 4-C", event:"Dance Competition — World of Dance", type:"General", price:120, status:"valid" },
  { id:"TKT-88197", holder:"Kian Dela Torre", section:"BSIT 1-D", event:"Mr & Ms OLLC 2026", type:"General", price:100, status:"voided" },
  { id:"TKT-88176", holder:"Samantha Ong", section:"BSBA 3-A", event:"ML Tournament 2026", type:"VIP", price:300, status:"used" },
  { id:"TKT-88174", holder:"Rafael Santos", section:"BSCS 2-A", event:"Battle of the Bands", type:"General", price:150, status:"valid" },
  { id:"TKT-88160", holder:"Nicole Bautista", section:"BSIT 4-B", event:"Tawag ng Tanghalan OLLC", type:"General", price:100, status:"used" },
  { id:"TKT-88155", holder:"Josh Fernandez", section:"BSA 1-C", event:"Film Festival OLLC", type:"General", price:130, status:"valid" },
  { id:"TKT-88140", holder:"Trisha Ramos", section:"BSBA 2-D", event:"Dance Competition — World of Dance", type:"VIP", price:280, status:"used" },
  { id:"TKT-88132", holder:"Dominic Aquino", section:"BSIT 3-C", event:"ML Tournament 2026", type:"General", price:150, status:"voided" },
];

let activeFilter = "all";
let query = "";
let eventFilter = "All events";

const tbody = document.getElementById("table-body");
const eventSelect = document.getElementById("event-filter");

// populate event filter dropdown
const uniqueEvents = [...new Set(TICKETS.map(t => t.event))];
uniqueEvents.forEach(ev => {
  const opt = document.createElement("option");
  opt.textContent = ev;
  eventSelect.appendChild(opt);
});

function money(n){
  return "₱" + n.toLocaleString();
}

function badge(status){
  const map = { valid:"Valid", used:"Checked In", voided:"Voided" };
  return `<span class="badge ${status}"><span class="dot"></span>${map[status]}</span>`;
}

function typeChip(type){
  return `<span class="type-chip ${type === 'VIP' ? 'vip' : ''}">${type}</span>`;
}

function actionButtons(t){
  let extra = "";
  if(t.status === "valid"){
    extra = `
      <button class="action-btn checkin" title="Check in" onclick="setStatus('${t.id}','used')">
        <i class="fa-solid fa-check"></i>
      </button>
      <button class="action-btn void" title="Void" onclick="setStatus('${t.id}','voided')">
        <i class="fa-solid fa-xmark"></i>
      </button>`;
  }
  return `
    ${extra}
    <button class="action-btn" title="View">
      <i class="fa-solid fa-eye"></i>
    </button>`;
}

function render(){
  const filtered = TICKETS.filter(t => {
    const matchesFilter = activeFilter === "all" || t.status === activeFilter;
    const matchesEvent = eventFilter === "All events" || t.event === eventFilter;
    const q = query.toLowerCase().trim();
    const matchesQuery = !q ||
      t.holder.toLowerCase().includes(q) ||
      t.id.toLowerCase().includes(q);
    return matchesFilter && matchesEvent && matchesQuery;
  });

  if(filtered.length === 0){
    tbody.innerHTML = `<tr class="empty-row"><td colspan="7">No tickets match these filters.</td></tr>`;
  } else {
    tbody.innerHTML = filtered.map(t => `
      <tr>
        <td>
          <div class="ticket-id-cell">
            <div class="qr-chip">
              <i class="fa-solid fa-qrcode"></i>
            </div>
            <span class="ticket-id">${t.id}</span>
          </div>
        </td>
        <td>
          <div class="holder-name">${t.holder}</div>
          <div class="holder-sub">${t.section}</div>
        </td>
        <td class="event-name">${t.event}</td>
        <td>${typeChip(t.type)}</td>
        <td class="price">${money(t.price)}</td>
        <td>${badge(t.status)}</td>
        <td><div class="actions">${actionButtons(t)}</div></td>
      </tr>
    `).join("");
  }

  updateStats();
}

function updateStats(){
  const counts = { used:0, valid:0, voided:0 };
  TICKETS.forEach(t => counts[t.status]++);
  document.getElementById("stat-total").textContent = TICKETS.length;
  document.getElementById("stat-used").textContent = counts.used;
  document.getElementById("stat-valid").textContent = counts.valid;
  document.getElementById("stat-voided").textContent = counts.voided;
}

function setStatus(id, status){
  const t = TICKETS.find(x => x.id === id);
  if(t){ t.status = status; render(); }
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

eventSelect.addEventListener("change", e => {
  eventFilter = e.target.value;
  render();
});

document.getElementById("export-btn").addEventListener("click", () => {
  const header = "Ticket ID,Holder,Section,Event,Type,Price,Status\n";
  const rows = TICKETS.map(t =>
    [t.id, t.holder, t.section, t.event, t.type, t.price, t.status].join(",")
  ).join("\n");
  const blob = new Blob([header + rows], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "tickets.csv";
  a.click();
  URL.revokeObjectURL(url);
});

render();