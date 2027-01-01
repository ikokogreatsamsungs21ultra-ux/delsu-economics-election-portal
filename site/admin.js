"use strict";

const STORAGE_KEY = "delsu-economics-admin-preview-v1";
const defaultData = { registeredStudents: 0, votesCast: 0, status: "Not started" };
const $ = selector => document.querySelector(selector);

function getDemoData() {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (!stored) return { ...defaultData };
  const data = JSON.parse(stored);
  if (!data || !Number.isSafeInteger(data.registeredStudents) || data.registeredStudents < 0 ||
      !Number.isSafeInteger(data.votesCast) || data.votesCast < 0 || data.votesCast > data.registeredStudents ||
      !["Not started", "Ongoing", "Ended"].includes(data.status)) {
    throw new Error("Saved dashboard preview data is invalid. Use Reset data to restore the defaults.");
  }
  return data;
}

function showError(error) {
  $("#feedback").textContent = error.message;
  $("#feedback").style.color = "#963c38";
}

async function render() {
  const response = await fetch("./election.json", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load the published electoral positions.");
  const election = await response.json();
  if (!Array.isArray(election.positions)) throw new Error("The published positions list is invalid.");
  const data = getDemoData();
  const totalStudents = data.registeredStudents;
  const votes = Math.min(data.votesCast, totalStudents);
  const percent = totalStudents ? Math.round(votes / totalStudents * 100) : 0;
  const today = new Intl.DateTimeFormat(undefined, {
    weekday: "long", year: "numeric", month: "long", day: "numeric",
    hour: "2-digit", minute: "2-digit"
  }).format(new Date());

  $("#today").textContent = today;
  $("#electionStatus").textContent = data.status;
  $("#studentCount").textContent = totalStudents;
  $("#voteCount").textContent = votes;
  $("#positionCount").textContent = election.positions.length;
  $("#statusCard").textContent = data.status === "Ended" ? "Closed" : data.status;
  $("#votePercent").textContent = `${percent}%`;
  $("#overviewVotes").textContent = votes;
  $("#notVoted").textContent = totalStudents - votes;
  $("#overviewPercent").textContent = `${percent}%`;
  $("#voteRing").style.background = `conic-gradient(#2480f0 ${percent * 3.6}deg,#e8edf5 ${percent * 3.6}deg)`;
  $("#voteRing").setAttribute("aria-label", `${percent} percent of registered students have voted`);
  $("#registeredStudents").value = totalStudents;
  $("#votesCast").value = data.votesCast;
  $("#demoStatus").value = data.status;
}

$("#demoForm").addEventListener("submit", event => {
  event.preventDefault();
  const registeredStudents = Number($("#registeredStudents").value);
  const votesCast = Number($("#votesCast").value);
  const status = $("#demoStatus").value;
  if (!Number.isSafeInteger(registeredStudents) || registeredStudents < 0 ||
      !Number.isSafeInteger(votesCast) || votesCast < 0 || votesCast > registeredStudents) {
    $("#feedback").textContent = "Enter whole-number counts, and make sure votes cast does not exceed registered students.";
    $("#feedback").style.color = "#963c38";
    return;
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ registeredStudents, votesCast, status }));
  } catch (error) {
    showError(new Error(`Could not save preview data in this browser: ${error.message}`));
    return;
  }
  $("#feedback").textContent = "Preview data saved in this browser only.";
  $("#feedback").style.color = "#17684f";
  render().catch(showError);
});

function resetDemoData() {
  const confirmation = window.prompt("This only resets this browser's dashboard preview. Type RESET DATA to continue.");
  if (confirmation === null) return;
  if (confirmation.trim() !== "RESET DATA") {
    $("#feedback").textContent = "Reset cancelled. Type RESET DATA exactly to confirm.";
    $("#feedback").style.color = "#963c38";
    return;
  }
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    showError(new Error(`Could not reset preview data in this browser: ${error.message}`));
    return;
  }
  $("#feedback").textContent = "Browser-only dashboard data reset to defaults.";
  $("#feedback").style.color = "#17684f";
  render().catch(showError);
}

$("#resetData").addEventListener("click", resetDemoData);
$("#resetDataPanel").addEventListener("click", resetDemoData);
render().catch(showError);
