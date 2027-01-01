"use strict";

const state = { csrfToken: "", user: null, election: null, positions: [], candidates: [], results: null, overview: null, students: [], conversations: [], activeConversationId: null };
const $ = selector => document.querySelector(selector);
const $$ = selector => [...document.querySelectorAll(selector)];
const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);
const statusName = value => ({ not_started: "Not Started", ongoing: "Election Ongoing", ended: "Election Ended" })[value] || value;

function message(text, kind = "error") {
  const node = $("#notice");
  node.innerHTML = text ? `<div class="message ${kind}">${escapeHtml(text)}</div>` : "";
  if (text) window.scrollTo({ top: 0, behavior: "smooth" });
}

async function api(url, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body && !(options.body instanceof FormData)) headers.set("Content-Type", "application/json");
  if (["POST", "PUT", "PATCH", "DELETE"].includes(options.method || "GET")) headers.set("X-CSRF-Token", state.csrfToken);
  const response = await fetch(url, { credentials: "same-origin", ...options, headers });
  if (response.status === 204) return null;
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

const json = value => JSON.stringify(value);

function imageTag(candidate) {
  return `<img src="${escapeHtml(candidate.photo)}" alt="Photo of ${escapeHtml(candidate.name)}">`;
}

function renderCandidates(status) {
  const items = state.candidates.filter(candidate => candidate.status === status);
  return items.length ? items.map(candidate => `<article class="candidate">${imageTag(candidate)}<div class="grow"><strong>${escapeHtml(candidate.name)}</strong><span>${escapeHtml(candidate.positionName || state.positions.find(position => position.id === candidate.positionId)?.name || "Position")}</span></div></article>`).join("")
    : `<div class="empty">No ${escapeHtml(status)} candidates announced.</div>`;
}

function renderPublic() {
  $("#qualifiedList").innerHTML = renderCandidates("qualified");
  $("#disqualifiedList").innerHTML = renderCandidates("disqualified");
  const displayStatus = statusName(state.election?.status);
  $("#headerStatus").textContent = displayStatus;
  $("#heroStatus").textContent = displayStatus;
  $("#heroStatus").className = `status ${state.election?.status || ""}`;
  renderElectionTiming();
}

function formatDateTime(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short"
  }).format(new Date(value));
}

function renderElectionTiming() {
  const election = state.election;
  if (!election) return;
  let details;
  if (election.status === "not_started") {
    details = election.scheduledStartAt
      ? `Planned start: ${formatDateTime(election.scheduledStartAt)}. An administrator will start voting manually. Duration: ${election.durationMinutes} minutes.`
      : `Voting has not started. The administrator has not published a start time. Duration: ${election.durationMinutes} minutes.`;
  } else {
    details = `Started: ${formatDateTime(election.startsAt)} · ${election.status === "ended" ? "Ended" : "Expected end"}: ${formatDateTime(election.endsAt)}.`;
    if (election.status === "ongoing") {
      details += ` Time remaining: ${formatTime(Math.max(0, new Date(election.endsAt).getTime() - Date.now()))}.`;
    }
  }
  $("#publicElectionTiming").textContent = details;
}

function showView(name) {
  for (const id of ["publicView", "studentView", "adminView"]) $(`#${id}`).classList.toggle("hidden", id !== name);
  $("#logoutBtn").classList.toggle("hidden", !state.user);
}

function renderBallot() {
  if (!state.user || state.user.role !== "student") return;
  showView("studentView");
  const open = state.election?.status === "ongoing";
  const hasVoted = state.user.hasVoted;
  $("#studentStatus").textContent = hasVoted ? "Your ballot has been recorded. Thank you for participating." : open ? "Select one candidate for each position. Your selections remain private." : "Voting is not open. You can review qualified candidates below.";
  $("#receipt").classList.toggle("hidden", !hasVoted);
  $("#receipt").innerHTML = hasVoted ? "<h3>Vote recorded</h3><p class='subtle'>Your one-time ballot has already been submitted for this election.</p>" : "";
  $("#submitBallot").disabled = !open || hasVoted || !state.positions.length || state.positions.some(position => !state.candidates.some(candidate => candidate.positionId === position.id && candidate.status === "qualified"));
  $("#ballotPositions").innerHTML = state.positions.length ? state.positions.map(position => {
    const candidates = state.candidates.filter(candidate => candidate.positionId === position.id && candidate.status === "qualified");
    return `<section class="position"><h3>${escapeHtml(position.name)}</h3>${candidates.length ? candidates.map(candidate => `<label class="choice">${imageTag(candidate)}<span>${escapeHtml(candidate.name)}${candidate.manifesto ? `<small>${escapeHtml(candidate.manifesto)}</small>` : ""}</span><input type="radio" name="position-${escapeHtml(position.id)}" value="${escapeHtml(candidate.id)}" ${open && !hasVoted ? "" : "disabled"} required></label>`).join("") : `<div class="empty">No qualified candidates for this position.</div>`}</section>`;
  }).join("") : `<div class="empty">No voting positions are configured.</div>`;
}

function renderStats(target, overview) {
  const summary = target.id === "stats"
    ? [
        ["Registered Students", overview.eligible, "♟"],
        ["Votes Cast", overview.voted, "▣"],
        ["Positions", state.positions.length, "🏆"],
        ["Election Status", overview.status === "ended" ? "Closed" : statusName(overview.status), "◷"]
      ]
    : [
        ["Eligible students", overview.eligible, "♟"],
        ["Voted", overview.voted, "▣"],
        ["Yet to vote", overview.remaining, "◷"],
        ["Election status", statusName(overview.status), "✓"]
      ];
  target.innerHTML = summary.map(([label, value, icon]) => `<div class="stat stat-item"><span class="stat-icon" aria-hidden="true">${icon}</span><div class="stat-value"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div></div>`).join("");
}

function renderAdminOverview() {
  if (!state.overview) return;
  const status = statusName(state.overview.status);
  const turnout = state.overview.eligible
    ? Math.round(state.overview.voted / state.overview.eligible * 100)
    : 0;
  renderStats($("#stats"), state.overview);
  renderStats($("#monitorStats"), state.overview);
  $("#adminDate").textContent = new Intl.DateTimeFormat(undefined, {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
    hour: "2-digit", minute: "2-digit"
  }).format(new Date());
  $("#welcomeStatus").textContent = status;
  $("#turnoutPercent").textContent = `${turnout}%`;
  $("#voteRing").style.background = `conic-gradient(var(--blue) ${turnout * 3.6}deg,#e8edf5 ${turnout * 3.6}deg)`;
  $("#voteRing").setAttribute("aria-label", `${turnout} percent turnout`);
  $("#overviewVotes").textContent = state.overview.voted;
  $("#overviewRemaining").textContent = state.overview.remaining;
  $("#overviewStatus").textContent = status;
  $("#adminStatus").textContent = statusName(state.overview.status);
  $("#adminStatus").className = `badge ${state.overview.status}`;
  $("#startElection").disabled = state.overview.status !== "not_started";
  $("#endElection").disabled = state.overview.status !== "ongoing";
  const remainingMs = state.overview.endsAt ? Math.max(0, new Date(state.overview.endsAt).getTime() - Date.now()) : 0;
  $("#countdown").textContent = state.overview.status === "ongoing" ? `Time remaining: ${formatTime(remainingMs)}` : state.overview.status === "ended" ? "Voting is closed." : "Election has not started.";
  $("#monitorCountdown").textContent = $("#countdown").textContent;
  $("#duration").value = state.overview.durationMinutes;
  $("#duration").disabled = state.overview.status !== "not_started";
  $("#durationForm button").disabled = state.overview.status !== "not_started";
  const scheduledStart = state.overview.scheduledStartAt;
  if (scheduledStart) {
    const localValue = new Date(scheduledStart);
    localValue.setMinutes(localValue.getMinutes() - localValue.getTimezoneOffset());
    $("#scheduledStart").value = localValue.toISOString().slice(0, 16);
  } else {
    $("#scheduledStart").value = "";
  }
  $("#scheduledStart").disabled = state.overview.status !== "not_started";
  $("#scheduleForm button").disabled = state.overview.status !== "not_started";
  $("#clearSchedule").disabled = state.overview.status !== "not_started";
  $("#activityTable").innerHTML = state.overview.activity.length ? `<table><thead><tr><th>Activity</th><th>Details</th><th>Time (UTC)</th></tr></thead><tbody>${state.overview.activity.map(item => `<tr><td>${escapeHtml(item.action)}</td><td>${escapeHtml(JSON.stringify(item.details))}</td><td>${escapeHtml(new Date(item.created_at).toLocaleString())}</td></tr>`).join("")}</tbody></table>` : `<div class="empty">No administrator activity yet.</div>`;
}

function formatTime(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const rest = seconds % 60;
  return `${days ? `${days}d ` : ""}${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(rest).padStart(2, "0")}`;
}

async function refreshOverview() {
  state.overview = await api("/api/admin/overview");
  state.election = {
    ...state.election,
    id: state.overview.electionId,
    status: state.overview.status,
    startsAt: state.overview.startsAt,
    endsAt: state.overview.endsAt
  };
  renderAdminOverview();
  return state.overview;
}

async function loadAdminPositions() {
  state.positions = await api("/api/admin/positions");
  $("#positionTable").innerHTML = state.positions.length ? `<table><thead><tr><th>Order</th><th>Position</th><th>Actions</th></tr></thead><tbody>${state.positions.map((position, index) => `<tr><td>${index + 1}</td><td>${escapeHtml(position.name)}</td><td><div class="actions"><button class="btn outline small" data-order="${index}" data-direction="-1" ${index === 0 || state.election.status !== "not_started" ? "disabled" : ""} aria-label="Move ${escapeHtml(position.name)} up">↑</button><button class="btn outline small" data-order="${index}" data-direction="1" ${index === state.positions.length - 1 || state.election.status !== "not_started" ? "disabled" : ""} aria-label="Move ${escapeHtml(position.name)} down">↓</button><button class="btn outline small" data-edit-position="${escapeHtml(position.id)}" ${state.election.status !== "not_started" ? "disabled" : ""}>Edit</button><button class="btn danger small" data-delete-position="${escapeHtml(position.id)}" ${state.election.status !== "not_started" ? "disabled" : ""}>Delete</button></div></td></tr>`).join("")}</tbody></table>` : `<div class="empty">No positions yet.</div>`;
  $("#candidatePosition").innerHTML = state.positions.map(position => `<option value="${escapeHtml(position.id)}">${escapeHtml(position.name)}</option>`).join("");
}

async function loadAdminStudents() {
  state.students = await api("/api/admin/students");
  $("#studentTable").innerHTML = state.students.length ? `<table><thead><tr><th>Matriculation number</th><th>Participation</th><th>State</th></tr></thead><tbody>${state.students.map(student => `<tr><td>${escapeHtml(student.matric)}</td><td>${student.has_voted ? "Voted" : "Not voted"}</td><td><button class="btn outline small" data-toggle-student="${escapeHtml(student.id)}" data-disabled="${Boolean(student.disabled_at)}" ${state.election.status !== "not_started" ? "disabled" : ""}>${student.disabled_at ? "Re-enable" : "Disable"}</button></td></tr>`).join("")}</tbody></table>` : `<div class="empty">No eligible students registered.</div>`;
}

async function loadAdminCandidates() {
  const candidates = await api("/api/admin/candidates");
  $("#candidateTable").innerHTML = candidates.length ? candidates.map(candidate => `<article class="candidate">${imageTag(candidate)}<div class="grow"><strong>${escapeHtml(candidate.name)}</strong><span>${escapeHtml(candidate.positionName)}</span><span class="badge ${escapeHtml(candidate.status)}">${escapeHtml(candidate.status)}</span><span>${escapeHtml(candidate.manifesto || "No manifesto")}</span></div><div class="actions"><button class="btn outline small" data-candidate-status="qualified" data-candidate-id="${escapeHtml(candidate.id)}" ${candidate.status === "qualified" || state.election.status !== "not_started" ? "disabled" : ""}>Qualify</button><button class="btn outline small" data-candidate-status="disqualified" data-candidate-id="${escapeHtml(candidate.id)}" ${candidate.status === "disqualified" || state.election.status !== "not_started" ? "disabled" : ""}>Disqualify</button><button class="btn outline small" data-edit-candidate="${escapeHtml(candidate.id)}" ${state.election.status !== "not_started" ? "disabled" : ""}>Edit</button><button class="btn danger small" data-delete-candidate="${escapeHtml(candidate.id)}" ${state.election.status !== "not_started" ? "disabled" : ""}>Remove</button></div></article>`).join("") : `<div class="empty">No candidates have been registered.</div>`;
}

function renderChatMessages(target, messages, currentRole) {
  target.innerHTML = messages.length ? messages.map(item => {
    const ownMessage = item.sender_role === currentRole;
    const author = ownMessage ? "You" : currentRole === "admin" ? "Student" : "Election administrator";
    return `<article class="chat-message ${ownMessage ? "outgoing" : ""}"><p>${escapeHtml(item.message)}</p><time>${author} · ${escapeHtml(new Date(item.created_at).toLocaleString())}</time></article>`;
  }).join("") : `<div class="empty">No messages yet. Send a message to start the conversation.</div>`;
  target.scrollTop = target.scrollHeight;
}

async function loadStudentSupportMessages() {
  const messages = await api("/api/student/support/messages");
  renderChatMessages($("#studentChatMessages"), messages, "student");
}

async function loadAdminConversation(studentId) {
  const conversation = state.conversations.find(item => item.studentId === studentId);
  if (!conversation) throw new Error("Student conversation not found.");
  state.activeConversationId = studentId;
  $("#adminChatTitle").textContent = `Conversation with ${conversation.matric}`;
  $("#chatStudentId").value = studentId;
  $("#adminChatForm").classList.remove("hidden");
  const messages = await api(`/api/admin/support/conversations/${encodeURIComponent(studentId)}/messages`);
  renderChatMessages($("#adminChatMessages"), messages, "admin");
  $("#adminConversationList").querySelectorAll("[data-conversation-id]").forEach(button => {
    button.classList.toggle("active", button.dataset.conversationId === studentId);
  });
}

async function loadAdminConversations() {
  state.conversations = await api("/api/admin/support/conversations");
  $("#adminConversationList").innerHTML = state.conversations.length
    ? state.conversations.map(item => `<button class="chat-conversation" type="button" data-conversation-id="${escapeHtml(item.studentId)}"><strong>${escapeHtml(item.matric)}</strong><span>${escapeHtml(item.lastMessage)}</span></button>`).join("")
    : `<div class="empty">No student conversations yet.</div>`;
  const active = state.conversations.find(item => item.studentId === state.activeConversationId) || state.conversations[0];
  if (active) {
    await loadAdminConversation(active.studentId);
  } else {
    state.activeConversationId = null;
    $("#adminChatTitle").textContent = "Select a student conversation";
    $("#adminChatForm").classList.add("hidden");
    $("#adminChatMessages").innerHTML = `<div class="empty">Student messages will appear here.</div>`;
  }
}

function renderResults() {
  const ended = state.election?.status === "ended";
  $("#resultsLock").textContent = ended ? `Final results · ${state.results?.totalVoters || 0} voters · ${state.results?.unusedRegistrations || 0} unused registrations` : "Results remain hidden until the administrator ends the election.";
  $("#downloadCsv").classList.toggle("hidden", !ended);
  for (const selector of ["#publicFinalResults", "#studentFinalResults"]) $(selector).classList.toggle("hidden", !ended || !state.results);
  if (!ended || !state.results) {
    $("#resultsTable").innerHTML = `<div class="empty">Final results are not available.</div>`;
    return;
  }
  const report = `${state.results.positions.map(position => `<section class="position"><h3>${escapeHtml(position.name)} · ${position.totalVotes} votes</h3>${position.candidates.length ? `<div class="table-wrap"><table><thead><tr><th>Candidate</th><th>Votes</th><th>Share</th><th>Result</th></tr></thead><tbody>${position.candidates.map(candidate => `<tr><td>${escapeHtml(candidate.name)}</td><td>${candidate.votes}</td><td><div>${candidate.percent}%</div><div class="progress"><i style="width:${candidate.percent}%"></i></div></td><td>${position.winnerIds.includes(candidate.id) ? `<span class="badge qualified">${position.winnerIds.length > 1 ? "Tie" : "Winner"}</span>` : ""}</td></tr>`).join("")}</tbody></table></div>` : `<p class="subtle">No candidates for this position.</p>`}</section>`).join("")}<p class="subtle">Total voters: ${state.results.totalVoters} · Eligible: ${state.results.eligibleStudents} · Unused registrations: ${state.results.unusedRegistrations}</p>`;
  $("#resultsTable").innerHTML = report;
  $("#publicResultsTable").innerHTML = report;
  $("#studentResultsTable").innerHTML = report;
}

async function loadAdmin() {
  const [bootstrap] = await Promise.all([api("/api/bootstrap")]);
  state.election = bootstrap.election;
  state.positions = bootstrap.positions;
  state.candidates = bootstrap.candidates;
  state.results = bootstrap.results;
  await Promise.all([refreshOverview(), loadAdminPositions(), loadAdminStudents(), loadAdminCandidates(), loadAdminConversations()]);
  renderResults();
}

async function refresh() {
  const bootstrap = await api("/api/bootstrap");
  state.csrfToken = bootstrap.csrfToken;
  state.user = bootstrap.user;
  state.election = bootstrap.election;
  state.positions = bootstrap.positions;
  state.candidates = bootstrap.candidates;
  state.results = bootstrap.results;
  renderPublic();
  renderResults();
  if (!state.user) return showView("publicView");
  if (state.user.role === "student") {
    renderBallot();
    await loadStudentSupportMessages();
    return;
  }
  showView("adminView");
  await loadAdmin();
}

async function onSubmit(selector, callback) {
  $(selector).addEventListener("submit", async event => {
    event.preventDefault();
    try {
      await callback(event);
    } catch (error) {
      message(error.message);
    }
  });
}

$("#studentLogin").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const result = await api("/api/auth/student", { method: "POST", body: json({ matric: $("#studentMatric").value }) });
    state.csrfToken = result.csrfToken;
    state.user = result.user;
    await refresh();
  } catch (error) {
    message(error.message);
  }
});

$("#adminLogin").addEventListener("submit", async event => {
  event.preventDefault();
  try {
    const result = await api("/api/auth/admin", { method: "POST", body: json({ username: $("#adminUsername").value, password: $("#adminPassword").value }) });
    state.csrfToken = result.csrfToken;
    state.user = result.user;
    $("#adminPassword").value = "";
    await refresh();
  } catch (error) {
    message(error.message);
  }
});

$("#logoutBtn").addEventListener("click", async () => {
  try {
    await api("/api/auth/logout", { method: "POST", body: "{}" });
    state.user = null;
    await refresh();
  } catch (error) {
    message(error.message);
  }
});

$("#supportChatShortcut").addEventListener("click", () => {
  if (state.user?.role === "student") {
    $("#studentSupport").scrollIntoView({ behavior: "smooth", block: "center" });
    $("#studentChatMessage").focus({ preventScroll: true });
  } else if (state.user?.role === "admin") {
    $('[data-section="support"]').click();
    $("#panel-support").scrollIntoView({ behavior: "smooth", block: "center" });
  } else {
    message("Sign in with a registered matriculation number to chat with the administrator.", "info");
    $("#studentLogin").scrollIntoView({ behavior: "smooth", block: "center" });
    $("#studentMatric").focus({ preventScroll: true });
  }
});

onSubmit("#studentChatForm", async event => {
  await api("/api/student/support/messages", {
    method: "POST",
    body: json({ message: $("#studentChatMessage").value })
  });
  event.target.reset();
  await loadStudentSupportMessages();
  message("Message sent to the election administrator.", "success");
});

$("#refreshStudentChat").addEventListener("click", () => {
  loadStudentSupportMessages().catch(error => message(error.message));
});

$("#adminConversationList").addEventListener("click", event => {
  const button = event.target.closest("[data-conversation-id]");
  if (button) loadAdminConversation(button.dataset.conversationId).catch(error => message(error.message));
});

$("#refreshAdminChat").addEventListener("click", () => {
  loadAdminConversations().catch(error => message(error.message));
});

onSubmit("#adminChatForm", async event => {
  const studentId = $("#chatStudentId").value;
  await api(`/api/admin/support/conversations/${encodeURIComponent(studentId)}/messages`, {
    method: "POST",
    body: json({ message: $("#adminChatMessage").value })
  });
  event.target.reset();
  state.activeConversationId = studentId;
  await loadAdminConversations();
  message("Reply sent to the student.", "success");
});

$("#ballotForm").addEventListener("submit", async event => {
  event.preventDefault();
  const choices = state.positions.map(position => {
    const selected = $(`input[name="position-${CSS.escape(position.id)}"]:checked`);
    return selected ? { positionId: position.id, candidateId: selected.value } : null;
  });
  if (choices.some(choice => !choice)) return message("Select one candidate for every position.");
  const review = choices.map(choice => {
    const candidate = state.candidates.find(item => item.id === choice.candidateId);
    const position = state.positions.find(item => item.id === choice.positionId);
    return `${position.name}: ${candidate?.name || "Unknown candidate"}`;
  }).join("\n");
  if (!window.confirm(`Review your selections:\n\n${review}\n\nSubmit this ballot? It cannot be changed.`)) return;
  try {
    const receipt = await api("/api/ballots", { method: "POST", body: json({ choices }) });
    message(`Your vote has been counted. Private confirmation: ${receipt.receipt}`, "success");
    await refresh();
  } catch (error) {
    message(error.message);
  }
});

$$("[data-refresh]").forEach(button => button.addEventListener("click", () => refresh().catch(error => message(error.message))));

$$("[data-section]").forEach(button => button.addEventListener("click", async () => {
  $$(".sidebar button").forEach(item => item.classList.toggle("active", item === button));
  $$(".admin-panel").forEach(panel => {
    panel.classList.toggle("active", panel.id === `panel-${button.dataset.section}`);
    panel.classList.toggle("hidden", panel.id !== `panel-${button.dataset.section}`);
  });
  if (button.dataset.section === "results") {
    try {
      const current = await api("/api/bootstrap");
      state.election = current.election;
      state.results = current.results;
      renderResults();
    } catch (error) {
      message(error.message);
    }
  } else if (button.dataset.section === "support") {
    try {
      await loadAdminConversations();
    } catch (error) {
      message(error.message);
    }
  }
}));

onSubmit("#positionForm", async event => {
  await api("/api/admin/positions", { method: "POST", body: json({ name: $("#positionName").value }) });
  event.target.reset();
  await refresh();
  message("Position added.", "success");
});

$("#positionTable").addEventListener("click", async event => {
  const edit = event.target.closest("[data-edit-position]");
  const remove = event.target.closest("[data-delete-position]");
  const order = event.target.closest("[data-order]");
  try {
    if (edit) {
      const position = state.positions.find(item => item.id === edit.dataset.editPosition);
      const name = window.prompt("Edit position name", position?.name);
      if (name === null) return;
      await api(`/api/admin/positions/${encodeURIComponent(position.id)}`, { method: "PATCH", body: json({ name }) });
      await refresh();
    } else if (remove) {
      if (!window.confirm("Delete this position and its candidates?")) return;
      await api(`/api/admin/positions/${encodeURIComponent(remove.dataset.deletePosition)}`, { method: "DELETE" });
      await refresh();
    } else if (order) {
      const source = Number(order.dataset.order);
      const target = source + Number(order.dataset.direction);
      const ids = state.positions.map(position => position.id);
      [ids[source], ids[target]] = [ids[target], ids[source]];
      await api("/api/admin/positions/order", { method: "PATCH", body: json({ ids }) });
      await refresh();
    }
  } catch (error) {
    message(error.message);
  }
});

onSubmit("#studentsForm", async event => {
  const file = $("#studentCsv").files[0];
  const raw = file ? await file.text() : $("#studentRoster").value;
  const values = raw.split(/\r?\n/).map(line => {
    const firstColumn = line.match(/^\s*"((?:[^"]|"")*)"/);
    return (firstColumn ? firstColumn[1].replaceAll('""', '"') : line.split(",")[0]).trim();
  }).filter(Boolean);
  const matricNumbers = values.filter((value, index) => !(index === 0 && /matric|student.?number/i.test(value)));
  if (!matricNumbers.length) throw new Error("Add at least one matriculation number or choose a CSV file.");
  const result = await api("/api/admin/students", { method: "POST", body: json({ matricNumbers }) });
  event.target.reset();
  await refresh();
  message(`Registered ${result.inserted} new student${result.inserted === 1 ? "" : "s"}; ignored ${result.duplicates} duplicate${result.duplicates === 1 ? "" : "s"}.`, "success");
});

$("#studentTable").addEventListener("click", async event => {
  const button = event.target.closest("[data-toggle-student]");
  if (!button) return;
  try {
    await api(`/api/admin/students/${encodeURIComponent(button.dataset.toggleStudent)}`, {
      method: "PATCH",
      body: json({ disabled: button.dataset.disabled !== "true" })
    });
    await refresh();
  } catch (error) {
    message(error.message);
  }
});

onSubmit("#candidateForm", async event => {
  const form = event.target;
  const body = new FormData(form);
  body.set("fullName", $("#candidateName").value);
  body.set("positionId", $("#candidatePosition").value);
  body.set("manifesto", $("#candidateManifesto").value);
  body.set("photo", $("#candidatePhoto").files[0]);
  await api("/api/admin/candidates", { method: "POST", body });
  form.reset();
  await refresh();
  message("Candidate registered as pending review.", "success");
});

$("#candidateTable").addEventListener("click", async event => {
  const status = event.target.closest("[data-candidate-status]");
  const edit = event.target.closest("[data-edit-candidate]");
  const remove = event.target.closest("[data-delete-candidate]");
  try {
    if (status) {
      await api(`/api/admin/candidates/${encodeURIComponent(status.dataset.candidateId)}/status`, {
        method: "PATCH",
        body: json({ status: status.dataset.candidateStatus })
      });
    } else if (edit) {
      const candidates = await api("/api/admin/candidates");
      const candidate = candidates.find(item => item.id === edit.dataset.editCandidate);
      if (!candidate) throw new Error("Candidate not found.");
      const fullName = window.prompt("Candidate full name", candidate.name);
      if (fullName === null) return;
      const manifesto = window.prompt("Candidate manifesto", candidate.manifesto);
      if (manifesto === null) return;
      const photo = window.confirm("Do you want to replace the candidate photo?");
      const body = new FormData();
      body.set("fullName", fullName);
      body.set("manifesto", manifesto);
      if (photo) {
        const picker = document.createElement("input");
        picker.type = "file";
        picker.accept = "image/jpeg,image/png,image/webp";
        picker.click();
        await new Promise((resolve, reject) => {
          picker.addEventListener("change", () => {
            if (!picker.files[0]) return reject(new Error("Choose a photo or cancel the edit."));
            body.set("photo", picker.files[0]);
            resolve();
          }, { once: true });
          window.setTimeout(() => reject(new Error("Photo selection cancelled.")), 60000);
        });
      }
      await api(`/api/admin/candidates/${encodeURIComponent(candidate.id)}`, { method: "PATCH", body });
    } else if (remove) {
      if (!window.confirm("Remove this candidate before voting starts?")) return;
      await api(`/api/admin/candidates/${encodeURIComponent(remove.dataset.deleteCandidate)}`, { method: "DELETE" });
    } else return;
    await refresh();
  } catch (error) {
    message(error.message);
  }
});

onSubmit("#durationForm", async event => {
  await api("/api/admin/election/duration", { method: "PATCH", body: json({ minutes: Number($("#duration").value) }) });
  await refresh();
  message("Election duration saved.", "success");
});

onSubmit("#scheduleForm", async event => {
  const localValue = $("#scheduledStart").value;
  const startsAt = localValue ? new Date(localValue).toISOString() : null;
  await api("/api/admin/election/schedule", { method: "PATCH", body: json({ startsAt }) });
  await refresh();
  message(startsAt ? "Planned start time published." : "Planned start time cleared.", "success");
});

$("#clearSchedule").addEventListener("click", () => {
  $("#scheduledStart").value = "";
  $("#scheduleForm").requestSubmit();
});

onSubmit("#passwordForm", async event => {
  const currentPassword = $("#currentPassword").value;
  const newPassword = $("#newPassword").value;
  if (newPassword !== $("#confirmPassword").value) throw new Error("The new passwords do not match.");
  if (newPassword.length < 14) throw new Error("Use a new password with at least 14 characters.");
  await api("/api/admin/password", {
    method: "POST",
    body: json({ currentPassword, newPassword })
  });
  event.target.reset();
  message("Administrator password changed.", "success");
});

$("#startElection").addEventListener("click", async () => {
  if (!window.confirm("Start voting now? Candidate and voter registers will be locked.")) return;
  try {
    await api("/api/admin/election/start", { method: "POST", body: "{}" });
    await refresh();
    message("Election started.", "success");
  } catch (error) {
    message(error.message);
  }
});

$("#endElection").addEventListener("click", async () => {
  if (!window.confirm("End the election now? Voting will close and final results will become visible.")) return;
  try {
    await api("/api/admin/election/end", { method: "POST", body: "{}" });
    await refresh();
    message("Election ended. Final results are now available.", "success");
  } catch (error) {
    message(error.message);
  }
});

onSubmit("#resetForm", async event => {
  if (!window.confirm("Create a fresh election? Previous election records will be archived. All registered students will be disabled, and candidates will need to be registered again. Positions and administrator accounts will be kept.")) return;
  const result = await api("/api/admin/election/reset", { method: "POST", body: json({ confirmation: $("#resetConfirmation").value }) });
  event.target.reset();
  await refresh();
  message(`Fresh election created. ${result.disabledStudents} previous student registration${result.disabledStudents === 1 ? " was" : "s were"} disabled; register the new roster and candidates. Positions, administrator accounts, and archived election records were preserved.`, "success");
});

$("#printResults").addEventListener("click", () => window.print());
window.setInterval(() => {
  renderElectionTiming();
  if (state.user?.role === "admin" && state.overview?.status === "ongoing") {
    const remaining = Math.max(0, new Date(state.overview.endsAt).getTime() - Date.now());
    $("#countdown").textContent = remaining ? `Time remaining: ${formatTime(remaining)}` : "Election time limit reached; refreshing status…";
    $("#monitorCountdown").textContent = $("#countdown").textContent;
    if (!remaining) refresh().catch(error => message(error.message));
    else if (Date.now() - lastAdminRefresh >= 10000) {
      lastAdminRefresh = Date.now();
      const previousId = state.election?.id;
      const previousStatus = state.election?.status;
      refreshOverview().then(overview => {
        if (overview.electionId !== previousId || overview.status !== previousStatus) refresh();
      }).catch(error => message(error.message));
    }
    if (state.activeConversationId && Date.now() - lastSupportRefresh >= 10000) {
      lastSupportRefresh = Date.now();
      loadAdminConversations().catch(error => message(error.message));
    }
  } else if (state.user?.role === "admin") {
    if (Date.now() - lastAdminRefresh >= 10000) {
      lastAdminRefresh = Date.now();
      const previousId = state.election?.id;
      const previousStatus = state.election?.status;
      refreshOverview().then(overview => {
        if (overview.electionId !== previousId || overview.status !== previousStatus) refresh();
      }).catch(error => message(error.message));
    }
    if (state.activeConversationId && Date.now() - lastSupportRefresh >= 10000) {
      lastSupportRefresh = Date.now();
      loadAdminConversations().catch(error => message(error.message));
    }
  } else if (Date.now() - lastPortalRefresh >= 15000) {
    lastPortalRefresh = Date.now();
    refresh().catch(error => message(error.message));
  }
}, 1000);

let lastPortalRefresh = Date.now();
let lastAdminRefresh = Date.now();
let lastSupportRefresh = Date.now();
refresh().catch(error => {
  message(`Portal setup required: ${error.message}. Configure the database and administrator, then start the server.`);
});
