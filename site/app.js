"use strict";

const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character]);

function renderCandidates(candidates, status) {
  const matching = candidates.filter(candidate => candidate.status === status);
  if (!matching.length) {
    return `<div class="empty">No ${status} candidates have been officially published yet.</div>`;
  }

  return matching.map(candidate => {
    const photo = typeof candidate.photo === "string" && candidate.photo.startsWith("./assets/candidates/")
      ? `<img src="${escapeHtml(candidate.photo)}" alt="Photo of ${escapeHtml(candidate.name)}" loading="lazy">`
      : "";
    return `<article class="candidate">${photo}<div><strong>${escapeHtml(candidate.name)}</strong><span>${escapeHtml(candidate.position)}</span><span class="badge ${status}">${status}</span>${candidate.manifesto ? `<span>${escapeHtml(candidate.manifesto)}</span>` : ""}</div></article>`;
  }).join("");
}

async function loadElectionInfo() {
  const response = await fetch("./election.json", { cache: "no-store" });
  if (!response.ok) throw new Error("Election information could not be loaded. Please try again later.");
  const data = await response.json();
  if (!Array.isArray(data.positions) || !Array.isArray(data.candidates)) {
    throw new Error("The published election information is incomplete.");
  }

  const status = typeof data.status === "string" ? data.status : "Not announced";
  document.querySelector("#headerStatus").textContent = status;
  document.querySelector("#heroStatus").textContent = status;
  document.querySelector("#electionTitle").textContent = data.title || "DELSU Economics Department Election";
  document.querySelector("#announcement").textContent = data.announcement || "No election update has been published yet.";
  document.querySelector("#updatedAt").textContent = data.updated ? `Last updated: ${data.updated}` : "";
  document.querySelector("#positions").innerHTML = data.positions.map(position => `<div class="position">${escapeHtml(position)}</div>`).join("");
  document.querySelector("#qualifiedList").innerHTML = renderCandidates(data.candidates, "qualified");
  document.querySelector("#disqualifiedList").innerHTML = renderCandidates(data.candidates, "disqualified");
}

loadElectionInfo().catch(error => {
  document.querySelector("#loadError").textContent = error.message;
  document.querySelector("#loadError").hidden = false;
  document.querySelector("#headerStatus").textContent = "Information unavailable";
  document.querySelector("#heroStatus").textContent = "Information unavailable";
  document.querySelector("#qualifiedList").innerHTML = "";
  document.querySelector("#disqualifiedList").innerHTML = "";
});
