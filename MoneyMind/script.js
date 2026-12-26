
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";

import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  onAuthStateChanged,
  GoogleAuthProvider,
  signInWithPopup,
  updateProfile
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";

import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js";

// FIREBASE CONFIGURATION - KEEP YOUR EXISTING PROJECT
const firebaseConfig = {
  apiKey: "AIzaSyBwTEnUVkXQtR_zPXs1lzQKC0yiZtpIT94",
  authDomain: "moneymind-80efd.firebaseapp.com",
  projectId: "moneymind-80efd",
  storageBucket: "moneymind-80efd.firebasestorage.app",
  messagingSenderId: "344971979411",
  appId: "1:344971979411:web:8d8ba916a8eb6229693b66",
  measurementId: "G-6GFRG7XMC8"
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: "select_account" });

const $ = id => document.getElementById(id);

let transactions = [];
let budgets = [];
let goals = [];
let currentUser = null;
let dataReady = false;
let authMode = "login";
let saveTimer = null;
let saveQueue = Promise.resolve();

const money = value =>
  "₹" + Number(value || 0).toLocaleString("en-IN", {
    maximumFractionDigits: 2
  });

function localDate(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function currentMonthKey() {
  return localDate().slice(0, 7);
}

$("transactionDate").value = localDate();

// GENERAL HELPERS
function escapeHTML(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

function setSyncStatus(message, isError = false) {
  $("syncStatus").textContent = message;
  $("syncStatus").classList.toggle("error", isError);
}

function setAuthMessage(message, success = false) {
  $("authMessage").textContent = message;
  $("authMessage").classList.toggle("success", success);
}

function authErrorMessage(error) {
  const messages = {
    "auth/email-already-in-use": "This email already has an account. Please sign in.",
    "auth/invalid-email": "Please enter a valid email address.",
    "auth/weak-password": "Choose a stronger password with at least 6 characters.",
    "auth/invalid-credential": "Email or password is incorrect.",
    "auth/user-not-found": "No account found with this email.",
    "auth/wrong-password": "Incorrect password.",
    "auth/network-request-failed": "Check your internet connection.",
    "auth/too-many-requests": "Too many attempts. Please try again later.",
    "auth/popup-closed-by-user": "Google sign-in was closed before completion.",
    "auth/popup-blocked": "Allow popups in your browser and try again.",
    "auth/unauthorized-domain": "This website address is not authorized in Firebase.",
    "auth/operation-not-allowed": "This sign-in method is not enabled in Firebase."
  };
  return messages[error.code] || "Something went wrong. Please try again.";
}

// AUTHENTICATION
function updateAuthScreen() {
  const signup = authMode === "signup";

  $("authTitle").textContent = signup ? "Create your account." : "Welcome back.";
  $("authDescription").textContent = signup
    ? "Start managing your money with MoneyMind."
    : "Sign in to manage your money.";
  $("authSubmit").textContent = signup ? "Create Account" : "Sign In";
  $("authSwitchText").textContent = signup
    ? "Already have an account?"
    : "Don't have an account?";
  $("authSwitch").textContent = signup ? "Sign in" : "Create account";
  $("authPassword").autocomplete = signup ? "new-password" : "current-password";
  $("forgotPassword").hidden = signup;
  setAuthMessage("");
}

$("authSwitch").addEventListener("click", () => {
  authMode = authMode === "signup" ? "login" : "signup";
  updateAuthScreen();
});

$("authForm").addEventListener("submit", async event => {
  event.preventDefault();

  const email = $("authEmail").value.trim();
  const password = $("authPassword").value;

  if (!email || password.length < 6) {
    setAuthMessage("Enter a valid email and a password of at least 6 characters.");
    return;
  }

  const button = $("authSubmit");
  button.disabled = true;
  button.textContent = "Please wait...";
  setAuthMessage("");

  try {
    if (authMode === "signup") {
      await createUserWithEmailAndPassword(auth, email, password);
    } else {
      await signInWithEmailAndPassword(auth, email, password);
    }
  } catch (error) {
    console.error(error);
    setAuthMessage(authErrorMessage(error));
  } finally {
    button.disabled = false;
    button.textContent = authMode === "signup" ? "Create Account" : "Sign In";
  }
});

$("googleSignInButton").addEventListener("click", async () => {
  const button = $("googleSignInButton");
  button.disabled = true;
  button.querySelector("span").textContent = "Connecting to Google...";
  setAuthMessage("");

  try {
    await signInWithPopup(auth, googleProvider);
  } catch (error) {
    console.error(error);
    setAuthMessage(authErrorMessage(error));
  } finally {
    button.disabled = false;
    button.querySelector("span").textContent = "Continue with Google";
  }
});

$("forgotPassword").addEventListener("click", async () => {
  const email = $("authEmail").value.trim();

  if (!email) {
    setAuthMessage("Enter your email address first.");
    $("authEmail").focus();
    return;
  }

  try {
    await sendPasswordResetEmail(auth, email);
    setAuthMessage("Password reset email sent. Check your inbox.", true);
  } catch (error) {
    setAuthMessage(authErrorMessage(error));
  }
});

$("logoutButton").addEventListener("click", async () => {
  try {
    await flushCloudSave();
    await signOut(auth);
  } catch (error) {
    console.error(error);
    setSyncStatus("Could not safely save your latest changes. Please retry.", true);
  }
});

// FIRESTORE - SAME DATA PATH AS YOUR ORIGINAL APP
function userDataRef(user) {
  return doc(db, "users", user.uid, "appData", "main");
}

function localKey(uid, key) {
  return `moneymind_${uid}_${key}`;
}

function readLegacyData(key) {
  try {
    const value = JSON.parse(localStorage.getItem("moneymind_" + key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function storeLocalData() {
  if (!currentUser || !dataReady) return;

  try {
    localStorage.setItem(localKey(currentUser.uid, "transactions"), JSON.stringify(transactions));
    localStorage.setItem(localKey(currentUser.uid, "budgets"), JSON.stringify(budgets));
    localStorage.setItem(localKey(currentUser.uid, "goals"), JSON.stringify(goals));
  } catch (error) {
    console.error("Local cache error:", error);
  }
}

async function loadCloudData(user) {
  dataReady = false;
  setSyncStatus("Loading your cloud data...");

  const snapshot = await getDoc(userDataRef(user));

  if (currentUser?.uid !== user.uid) return;

  if (snapshot.exists()) {
    const data = snapshot.data();

    transactions = Array.isArray(data.transactions) ? data.transactions : [];
    budgets = Array.isArray(data.budgets) ? data.budgets : [];
    goals = Array.isArray(data.goals) ? data.goals : [];
  } else {
    transactions = readLegacyData("transactions");
    budgets = readLegacyData("budgets");
    goals = readLegacyData("goals");

    await setDoc(userDataRef(user), {
      transactions,
      budgets,
      goals,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
  }

  if (currentUser?.uid !== user.uid) return;

  dataReady = true;
  storeLocalData();
  render();
  setSyncStatus("✓ Your data is synced to the cloud");
}

async function writeCloudData() {
  if (!currentUser || !dataReady) return;

  const user = currentUser;
  const payload = {
    transactions,
    budgets,
    goals,
    updatedAt: serverTimestamp()
  };

  const task = saveQueue.catch(() => {}).then(async () => {
    if (currentUser?.uid !== user.uid) return;
    await setDoc(userDataRef(user), payload, { merge: true });
  });

  saveQueue = task;

  try {
    await task;
    if (currentUser?.uid === user.uid) {
      setSyncStatus("✓ All changes saved to your account");
    }
  } catch (error) {
    console.error("Cloud save error:", error);
    setSyncStatus("Cloud save failed. Check your connection and Firestore rules.", true);
    throw error;
  }
}

function scheduleCloudSave() {
  if (!currentUser || !dataReady) return;

  storeLocalData();
  setSyncStatus("Saving your changes...");
  clearTimeout(saveTimer);

  saveTimer = setTimeout(() => {
    writeCloudData().catch(() => {});
  }, 500);
}

async function flushCloudSave() {
  clearTimeout(saveTimer);
  if (currentUser && dataReady) await writeCloudData();
}

onAuthStateChanged(auth, async user => {
  currentUser = user;
  dataReady = false;
  clearTimeout(saveTimer);

  if (!user) {
    transactions = [];
    budgets = [];
    goals = [];
    $("mainApp").hidden = true;
    $("authScreen").hidden = false;
    $("authForm").reset();
    updateAuthScreen();
    return;
  }

  $("authScreen").hidden = true;
  $("mainApp").hidden = false;

  $("profileEmail").textContent = user.email || "Personal Finance";
  $("profileName").textContent = user.displayName || "My Account";
  $("profileInitial").textContent =
    (user.displayName || user.email || "M").charAt(0).toUpperCase();

  $("displayNameInput").value = user.displayName || "";
  $("settingsEmail").value = user.email || "";

  try {
    await loadCloudData(user);
  } catch (error) {
    console.error(error);
    dataReady = false;
    setSyncStatus("Could not load cloud data. Check your connection and Firestore rules.", true);
    alert("MoneyMind could not load your cloud data. Please check your internet connection and Firestore security rules, then refresh.");
  }
});

// FINANCE CALCULATIONS
function totals(list = transactions) {
  return list.reduce((result, transaction) => {
    const amount = Number(transaction.amount) || 0;
    if (transaction.type === "income") result.income += amount;
    if (transaction.type === "expense") result.expense += amount;
    return result;
  }, { income: 0, expense: 0 });
}

function currentMonth() {
  const month = currentMonthKey();
  return transactions.filter(t => String(t.date || "").slice(0, 7) === month);
}

function monthlyExpenses(category) {
  return currentMonth()
    .filter(t => t.type === "expense" && t.category === category)
    .reduce((sum, t) => sum + Number(t.amount || 0), 0);
}

function render() {
  if (!dataReady) return;

  const all = totals();
  const balance = all.income - all.expense;
  const savingsRate = all.income > 0
    ? Math.round(balance / all.income * 100)
    : 0;

  $("balance").textContent = money(balance);
  $("income").textContent = money(all.income);
  $("expense").textContent = money(all.expense);
  $("dashboardSavings").textContent = savingsRate + "%";

  renderTransactions();
  renderBudgets();
  renderGoals();
  renderAnalytics();
}

// TRANSACTIONS
$("transactionForm").addEventListener("submit", event => {
  event.preventDefault();
  if (!dataReady) return;

  const name = $("transactionName").value.trim();
  const amount = Number($("transactionAmount").value);
  const date = $("transactionDate").value;

  if (!name || !Number.isFinite(amount) || amount <= 0 || !date) return;

  transactions.unshift({
    id: Date.now(),
    name,
    amount,
    type: $("transactionType").value,
    category: $("transactionCategory").value,
    date
  });

  $("transactionForm").reset();
  $("transactionDate").value = localDate();
  render();
  scheduleCloudSave();
});

function transactionHTML(t) {
  const income = t.type === "income";
  const id = escapeHTML(t.id);

  return `
    <div class="transaction-item">
      <div class="tx-left">
        <div class="tx-icon">${income ? "↗" : "↘"}</div>
        <div>
          <div class="tx-name">${escapeHTML(t.name)}</div>
          <div class="tx-meta">${escapeHTML(t.category)} · ${escapeHTML(t.date)}</div>
        </div>
      </div>
      <div class="tx-right ${income ? "positive" : "negative"}">
        ${income ? "+" : "-"}${money(t.amount)}
        <div class="tx-actions">
          <button class="edit-btn" data-edit="${id}">Edit</button>
          <button class="delete-btn" data-delete="${id}">Delete</button>
        </div>
      </div>
    </div>`;
}

function renderTransactions() {
  const recent = transactions.slice(0, 5);

  $("recentTransactions").innerHTML = recent.length
    ? recent.map(transactionHTML).join("")
    : '<div class="empty">No transactions yet. Add your first transaction!</div>';

  const query = $("transactionSearch").value.trim().toLowerCase();
  const type = $("transactionFilterType").value;
  const category = $("transactionFilterCategory").value;

  const filtered = transactions.filter(t => {
    const matchesText =
      String(t.name).toLowerCase().includes(query) ||
      String(t.category).toLowerCase().includes(query);

    const matchesType = type === "all" || t.type === type;
    const matchesCategory = category === "all" || t.category === category;

    return matchesText && matchesType && matchesCategory;
  });

  $("allTransactions").innerHTML = filtered.length
    ? filtered.map(transactionHTML).join("")
    : '<div class="empty">No matching transactions found.</div>';

  $("transactionCountLabel").textContent =
    `${filtered.length} of ${transactions.length} transactions`;
}

["transactionSearch", "transactionFilterType", "transactionFilterCategory"]
  .forEach(id => $(id).addEventListener("input", renderTransactions));

document.addEventListener("click", event => {
  if (!dataReady) return;

  const deleteButton = event.target.closest("[data-delete]");

  if (deleteButton) {
    if (!confirm("Delete this transaction?")) return;

    const id = deleteButton.dataset.delete;
    transactions = transactions.filter(t => String(t.id) !== id);
    render();
    scheduleCloudSave();
    return;
  }

  const editButton = event.target.closest("[data-edit]");

  if (editButton) {
    const id = editButton.dataset.edit;
    const transaction = transactions.find(t => String(t.id) === id);
    if (!transaction) return;

    const name = prompt("Transaction name:", transaction.name);
    if (name === null) return;

    const amount = prompt("Amount in ₹:", transaction.amount);
    if (amount === null) return;

    const validAmount = Number(amount);
    if (!name.trim() || !Number.isFinite(validAmount) || validAmount <= 0) {
      alert("Please enter a valid name and positive amount.");
      return;
    }

    const date = prompt("Date (YYYY-MM-DD):", transaction.date);
    if (date === null) return;

    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      alert("Please enter the date in YYYY-MM-DD format.");
      return;
    }

    transaction.name = name.trim();
    transaction.amount = validAmount;
    transaction.date = date;

    render();
    scheduleCloudSave();
  }
});

// BUDGETS
$("budgetForm").addEventListener("submit", event => {
  event.preventDefault();
  if (!dataReady) return;

  const category = $("budgetCategory").value;
  const limit = Number($("budgetLimit").value);

  if (!Number.isFinite(limit) || limit <= 0) return;

  const existing = budgets.find(b => b.category === category);

  if (existing) {
    existing.limit = limit;
  } else {
    budgets.push({ id: Date.now(), category, limit });
  }

  $("budgetForm").reset();
  render();
  scheduleCloudSave();
});

function renderBudgets() {
  const totalBudget = budgets.reduce((sum, b) => sum + Number(b.limit || 0), 0);
  const totalSpent = budgets.reduce((sum, b) => sum + monthlyExpenses(b.category), 0);

  $("totalBudgetStat").textContent = money(totalBudget);
  $("totalBudgetSpent").textContent = money(totalSpent);
  $("budgetRemaining").textContent = money(totalBudget - totalSpent);

  if (!budgets.length) {
    $("budgetList").innerHTML = '<div class="empty">No budgets yet. Create your first budget.</div>';
    $("dashboardBudget").innerHTML = '<div class="empty">Create a budget to track your spending.</div>';
    return;
  }

  $("budgetList").innerHTML = budgets.map(b => {
    const spent = monthlyExpenses(b.category);
    const percent = Math.round(spent / b.limit * 100);
    const width = Math.min(percent, 100);
    const warning = percent >= 80 && percent <= 100;
    const over = percent > 100;

    const alert = over
      ? '<div class="alert-text">⚠ Budget exceeded. Review your spending.</div>'
      : warning
        ? '<div class="alert-text">⚠ You have used 80% or more of this budget.</div>'
        : "";

    return `
      <div class="budget-item">
        <div class="budget-top">
          <strong>${escapeHTML(b.category)}</strong>
          <span>${money(spent)} / ${money(b.limit)}</span>
        </div>
        <div class="progress">
          <span class="${over ? "over" : warning ? "warning" : ""}" style="width:${width}%"></span>
        </div>
        <div class="item-actions">
          <span class="muted">${percent}% used</span>
          <button class="remove" data-budget-delete="${escapeHTML(b.id)}">Delete</button>
        </div>
        ${alert}
      </div>`;
  }).join("");

  $("dashboardBudget").innerHTML = budgets.slice(0, 4).map(b => {
    const spent = monthlyExpenses(b.category);
    const percent = Math.round(spent / b.limit * 100);

    return `
      <div class="budget-item">
        <div class="budget-top"><strong>${escapeHTML(b.category)}</strong><span>${percent}%</span></div>
        <div class="progress"><span class="${percent > 100 ? "over" : ""}" style="width:${Math.min(percent, 100)}%"></span></div>
        <div class="muted">${money(spent)} spent of ${money(b.limit)}</div>
      </div>`;
  }).join("");
}

// SAVINGS GOALS
$("goalForm").addEventListener("submit", event => {
  event.preventDefault();
  if (!dataReady) return;

  const name = $("goalName").value.trim();
  const target = Number($("goalTarget").value);

  if (!name || !Number.isFinite(target) || target <= 0) return;

  goals.push({
    id: Date.now(),
    name,
    target,
    saved: 0
  });

  $("goalForm").reset();
  render();
  scheduleCloudSave();
});

function renderGoals() {
  const targetTotal = goals.reduce((sum, g) => sum + Number(g.target || 0), 0);
  const savedTotal = goals.reduce((sum, g) => sum + Number(g.saved || 0), 0);
  const completed = goals.filter(g => Number(g.saved) >= Number(g.target)).length;

  $("goalTargetTotal").textContent = money(targetTotal);
  $("goalSavedTotal").textContent = money(savedTotal);
  $("goalCompleted").textContent = completed;

  if (!goals.length) {
    $("goalList").innerHTML = '<div class="empty">Your savings goals will appear here.</div>';
    $("dashboardGoals").innerHTML = '<div class="empty">Create your first savings goal.</div>';
    return;
  }

  const goalHTML = g => {
    const percent = Math.round(Number(g.saved || 0) / Number(g.target) * 100);
    const done = percent >= 100;

    return `
      <div class="goal-item">
        <div class="goal-top">
          <strong>${escapeHTML(g.name)}</strong>
          <strong>${money(g.saved)} / ${money(g.target)}</strong>
        </div>
        <div class="progress"><span style="width:${Math.min(percent, 100)}%"></span></div>
        <div class="item-actions">
          <span class="muted">${Math.min(percent, 100)}% completed</span>
          <button data-add-goal="${escapeHTML(g.id)}">＋ Add savings</button>
          <button class="remove" data-goal-delete="${escapeHTML(g.id)}">Delete</button>
        </div>
        ${done ? '<div class="goal-complete">✓ Goal completed!</div>' : ""}
      </div>`;
  };

  $("goalList").innerHTML = goals.map(goalHTML).join("");
  $("dashboardGoals").innerHTML = goals.slice(0, 3).map(goalHTML).join("");
}

// BUDGET AND GOAL ACTIONS
document.addEventListener("click", event => {
  if (!dataReady) return;

  const budgetDelete = event.target.closest("[data-budget-delete]");
  if (budgetDelete) {
    if (!confirm("Delete this budget?")) return;

    budgets = budgets.filter(b => String(b.id) !== budgetDelete.dataset.budgetDelete);
    render();
    scheduleCloudSave();
    return;
  }

  const goalDelete = event.target.closest("[data-goal-delete]");
  if (goalDelete) {
    if (!confirm("Delete this savings goal?")) return;

    goals = goals.filter(g => String(g.id) !== goalDelete.dataset.goalDelete);
    render();
    scheduleCloudSave();
    return;
  }

  const addGoal = event.target.closest("[data-add-goal]");
  if (addGoal) {
    const goal = goals.find(g => String(g.id) === addGoal.dataset.addGoal);
    if (!goal) return;

    const amount = Number(prompt("How much would you like to add to this goal? (₹)"));

    if (!Number.isFinite(amount) || amount <= 0) {
      alert("Enter a valid amount greater than zero.");
      return;
    }

    goal.saved = Number(goal.saved || 0) + amount;
    render();
    scheduleCloudSave();
  }
});

// ANALYTICS
function renderAnalytics() {
  if (!dataReady) return;

  const all = totals();
  const savingsRate = all.income
    ? Math.round((all.income - all.expense) / all.income * 100)
    : 0;

  const month = currentMonth();
  const monthly = totals(month);
  const totalBudget = budgets.reduce((sum, b) => sum + Number(b.limit || 0), 0);
  const spent = budgets.reduce((sum, b) => sum + monthlyExpenses(b.category), 0);
  const usage = totalBudget ? Math.round(spent / totalBudget * 100) : 0;

  $("savingsRate").textContent = savingsRate + "%";
  $("transactionCount").textContent = transactions.length;
  $("budgetUsage").textContent = usage + "%";

  $("monthlyReport").innerHTML = `
    <div class="report-row"><span>Monthly income</span><strong class="positive">${money(monthly.income)}</strong></div>
    <div class="report-row"><span>Monthly expenses</span><strong class="negative">${money(monthly.expense)}</strong></div>
    <div class="report-row"><span>Monthly balance</span><strong>${money(monthly.income - monthly.expense)}</strong></div>
    <div class="report-row"><span>Transactions this month</span><strong>${month.length}</strong></div>
    <div class="report-row"><span>Monthly budget usage</span><strong>${usage}%</strong></div>
  `;

  const categoryTotals = {};

  month.filter(t => t.type === "expense").forEach(t => {
    categoryTotals[t.category] = (categoryTotals[t.category] || 0) + Number(t.amount);
  });

  const top = Object.entries(categoryTotals).sort((a, b) => b[1] - a[1])[0];
  const insights = [];

  if (!transactions.length) {
    insights.push("Start recording your income and expenses. Your financial insights will become more useful as you add data.");
  } else {
    if (all.expense > all.income) {
      insights.push("Your recorded expenses are higher than your income. Review your spending and consider reducing non-essential costs.");
    } else {
      insights.push("Your recorded income is higher than your expenses. Keep building your savings habit.");
    }

    if (top) {
      insights.push(`Your highest spending category this month is ${escapeHTML(top[0])}, at ${money(top[1])}.`);
    }

    if (savingsRate >= 20) {
      insights.push("Your recorded savings rate is at least 20%. Keep up the habit.");
    } else if (all.income > 0) {
      insights.push("Consider setting a small savings target and reviewing recurring expenses.");
    }

    if (totalBudget && usage > 100) {
      insights.push("Your tracked budget categories have exceeded their combined monthly limits.");
    }
  }

  $("financialInsights").innerHTML = insights
    .map(item => `<div class="insight">✧ ${item}</div>`)
    .join("");

  drawComparison($("comparisonChart"), monthly.income, monthly.expense);
  drawComparison($("analyticsComparison"), monthly.income, monthly.expense);
  drawDonut(categoryTotals);
  drawMonthlyTrend();
}

function drawComparison(canvas, income, expense) {
  if (!canvas) return;

  const ctx = canvas.getContext("2d");
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 300;
  const height = 230;

  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const max = Math.max(income, expense, 1) * 1.2;
  const base = height - 35;

  ctx.strokeStyle = "#40334f";
  ctx.beginPath();
  ctx.moveTo(25, base);
  ctx.lineTo(width - 15, base);
  ctx.stroke();

  const bars = [
    { x: width * .28, value: income, color: "#a77af5", label: "Income" },
    { x: width * .68, value: expense, color: "#e18ca9", label: "Expenses" }
  ];

  bars.forEach(bar => {
    const barHeight = bar.value / max * (height - 85);

    ctx.fillStyle = bar.color;
    ctx.beginPath();
    ctx.roundRect(bar.x - 25, base - barHeight, 50, Math.max(barHeight, 2), 7);
    ctx.fill();

    ctx.fillStyle = "#c8bdd8";
    ctx.font = "11px Arial";
    ctx.textAlign = "center";
    ctx.fillText(bar.label, bar.x, height - 12);
    ctx.fillText(money(bar.value), bar.x, Math.max(14, base - barHeight - 9));
  });
}

function drawDonut(categories) {
  const canvas = $("expenseDonut");
  const ctx = canvas.getContext("2d");
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 300;
  const height = 230;

  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const entries = Object.entries(categories);
  const total = entries.reduce((sum, entry) => sum + entry[1], 0);
  const colors = ["#a77af5", "#64c9b2", "#e7a66d", "#df7fa4", "#6e9de8", "#d4c36f", "#bd8ddc", "#71b6cf"];

  const cx = width / 2;
  const cy = height / 2;
  const radius = Math.min(width, height) * .34;

  ctx.lineWidth = 18;

  if (!total) {
    ctx.strokeStyle = "#382c49";
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    let start = -Math.PI / 2;

    entries.forEach((entry, index) => {
      const angle = entry[1] / total * Math.PI * 2;
      ctx.beginPath();
      ctx.strokeStyle = colors[index % colors.length];
      ctx.arc(cx, cy, radius, start, start + angle);
      ctx.stroke();
      start += angle;
    });
  }

  ctx.fillStyle = "#fff";
  ctx.textAlign = "center";
  ctx.font = "bold 16px Arial";
  ctx.fillText(money(total), cx, cy + 5);

  ctx.font = "10px Arial";
  ctx.fillStyle = "#a99db9";
  ctx.fillText("Spent", cx, cy + 22);

  $("expenseLegend").innerHTML = entries.length
    ? entries.map((entry, index) => `
        <div class="legend-item">
          <span class="legend-dot" style="background:${colors[index % colors.length]}"></span>
          ${escapeHTML(entry[0])}: ${money(entry[1])}
        </div>`).join("")
    : '<div class="muted">No expenses recorded this month.</div>';
}

function drawMonthlyTrend() {
  const canvas = $("monthlyTrend");
  const ctx = canvas.getContext("2d");
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth || 500;
  const height = 260;

  canvas.width = width * ratio;
  canvas.height = height * ratio;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);

  const months = [];

  for (let i = 5; i >= 0; i--) {
    const date = new Date();
    date.setDate(1);
    date.setMonth(date.getMonth() - i);

    const key = localDate(date).slice(0, 7);
    const monthData = transactions.filter(t => String(t.date).slice(0, 7) === key);
    const values = totals(monthData);

    months.push({
      label: date.toLocaleDateString("en-IN", { month: "short" }),
      income: values.income,
      expense: values.expense
    });
  }

  const max = Math.max(1, ...months.flatMap(m => [m.income, m.expense])) * 1.15;
  const base = height - 38;
  const chartTop = 22;
  const chartHeight = base - chartTop;
  const groupWidth = (width - 40) / 6;

  ctx.strokeStyle = "#40334f";
  ctx.beginPath();
  ctx.moveTo(20, base);
  ctx.lineTo(width - 15, base);
  ctx.stroke();

  months.forEach((month, index) => {
    const center = 20 + groupWidth * index + groupWidth / 2;
    const barWidth = Math.min(16, groupWidth * .24);

    const incomeHeight = month.income / max * chartHeight;
    const expenseHeight = month.expense / max * chartHeight;

    ctx.fillStyle = "#a77af5";
    ctx.fillRect(center - barWidth - 2, base - incomeHeight, barWidth, Math.max(2, incomeHeight));

    ctx.fillStyle = "#e18ca9";
    ctx.fillRect(center + 2, base - expenseHeight, barWidth, Math.max(2, expenseHeight));

    ctx.fillStyle = "#c8bdd8";
    ctx.font = "10px Arial";
    ctx.textAlign = "center";
    ctx.fillText(month.label, center, height - 13);
  });

  ctx.font = "10px Arial";
  ctx.textAlign = "left";
  ctx.fillStyle = "#a77af5";
  ctx.fillText("■ Income", 15, 13);
  ctx.fillStyle = "#e18ca9";
  ctx.fillText("■ Expenses", 85, 13);
}

// MONEY COACH - RULE-BASED INSIGHTS, NOT A LIVE AI SERVICE
$("coachButton").addEventListener("click", () => {
  if (!dataReady) return;

  const all = totals();
  const month = totals(currentMonth());
  const rate = all.income
    ? Math.round((all.income - all.expense) / all.income * 100)
    : 0;

  const tips = [];

  if (!transactions.length) {
    tips.push("Start by adding a few income and expense records. Your Money Coach needs transaction history to analyse your finances.");
  } else {
    if (all.expense > all.income) {
      tips.push("Your recorded expenses exceed your income. Review optional purchases and look for spending you can reduce.");
    } else {
      tips.push("Your recorded income is higher than your expenses. Consider directing part of the difference towards a savings goal.");
    }

    if (rate < 10 && all.income > 0) {
      tips.push("Your recorded savings rate is below 10%. Try setting a small, achievable monthly savings target.");
    } else if (rate >= 20) {
      tips.push("Your recorded savings rate is 20% or higher. Maintain your saving routine.");
    }

    const expenses = {};
    currentMonth().filter(t => t.type === "expense").forEach(t => {
      expenses[t.category] = (expenses[t.category] || 0) + Number(t.amount);
    });

    const top = Object.entries(expenses).sort((a, b) => b[1] - a[1])[0];
    if (top) {
      tips.push(`${top[0]} is your largest recorded spending category this month at ${money(top[1])}. Check whether this matches your priorities.`);
    }

    budgets.forEach(b => {
      const spent = monthlyExpenses(b.category);
      const percent = Math.round(spent / b.limit * 100);

      if (percent >= 80) {
        tips.push(`Your ${b.category} budget is ${percent}% used. Be careful with additional spending in this category.`);
      }
    });

    if (goals.length) {
      const goal = goals.find(g => Number(g.saved) < Number(g.target));
      if (goal) {
        tips.push(`Your goal "${escapeHTML(goal.name)}" has ${money(Math.max(0, goal.target - goal.saved))} remaining to reach its target.`);
      }
    }
  }

  $("coachResult").innerHTML = `
    <h3>Your MoneyMind Report</h3>
    <div class="insight">Total recorded income: <strong>${money(all.income)}</strong></div>
    <div class="insight">Total recorded expenses: <strong>${money(all.expense)}</strong></div>
    <div class="insight">Overall recorded balance: <strong>${money(all.income - all.expense)}</strong></div>
    <div class="insight">This month's remaining balance: <strong>${money(month.income - month.expense)}</strong></div>
    <div class="insight">Recorded savings rate: <strong>${rate}%</strong></div>
    <h3>Suggestions for you</h3>
    ${tips.map(tip => `<div class="insight">✧ ${tip}</div>`).join("")}
    <p class="muted">These are automated insights based on your recorded data, not advice from a live AI service or a financial professional.</p>
  `;
});

// PROFILE SETTINGS
$("profileForm").addEventListener("submit", async event => {
  event.preventDefault();

  if (!currentUser) return;

  const name = $("displayNameInput").value.trim();

  if (!name) {
    $("profileMessage").textContent = "Please enter a display name.";
    return;
  }

  try {
    await updateProfile(currentUser, { displayName: name });

    $("profileName").textContent = name;
    $("profileInitial").textContent = name.charAt(0).toUpperCase();
    $("profileMessage").textContent = "✓ Profile updated successfully.";
  } catch (error) {
    console.error(error);
    $("profileMessage").textContent = "Could not update your profile. Please try again.";
  }
});

// EXPORT DATA
$("exportButton").addEventListener("click", () => {
  if (!dataReady) return;

  const rows = [
    ["Record Type", "Name / Category", "Amount / Target", "Type", "Date / Progress"]
  ];

  transactions.forEach(t => {
    rows.push(["Transaction", t.name, t.amount, t.type, t.date]);
  });

  budgets.forEach(b => {
    rows.push(["Budget", b.category, b.limit, "Monthly limit", ""]);
  });

  goals.forEach(g => {
    rows.push(["Savings Goal", g.name, g.target, "Target", `Saved: ${g.saved}`]);
  });

  const csv = rows.map(row =>
    row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")
  ).join("\n");

  const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");

  link.href = url;
  link.download = "MoneyMind-financial-data.csv";
  link.click();

  URL.revokeObjectURL(url);
});

// NAVIGATION
function showPage(id) {
  document.querySelectorAll(".page").forEach(page => {
    page.classList.toggle("active", page.id === id);
  });

  document.querySelectorAll(".nav-link").forEach(link => {
    link.classList.toggle("active", link.dataset.page === id);
  });

  const link = document.querySelector(`[data-page="${id}"]`);

  $("pageTitle").textContent = link
    ? link.textContent.replace(/^[^\w]+/, "").trim()
    : "Dashboard";

  if (id === "analytics" && dataReady) renderAnalytics();
}

document.querySelectorAll(".nav-link").forEach(link => {
  link.addEventListener("click", event => {
    event.preventDefault();
    showPage(link.dataset.page);
  });
});

document.querySelectorAll("[data-go]").forEach(button => {
  button.addEventListener("click", () => showPage(button.dataset.go));
});

window.addEventListener("resize", () => {
  if (!dataReady) return;

  if ($("dashboard").classList.contains("active")) {
    drawComparison($("comparisonChart"), totals(currentMonth()).income, totals(currentMonth()).expense);
  }

  if ($("analytics").classList.contains("active")) {
    renderAnalytics();
  }
});

// INITIAL DISPLAY
updateAuthScreen();
showPage("dashboard");
