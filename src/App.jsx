import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import {
  Bell,
  CalendarDays,
  Download,
  Moon,
  Plus,
  Sun,
  Trash2,
} from "lucide-react";
import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from "firebase/auth";
import { doc, getDoc, serverTimestamp, setDoc } from "firebase/firestore";
import { auth, db, firebaseEnabled, getPushToken } from "./firebase";
import "./App.css";

const STORAGE_KEY = "futuretrack_v2";
const COLORS = ["#22c55e", "#06b6d4", "#a855f7", "#f59e0b", "#ef4444", "#3b82f6"];

const defaultState = {
  profile: { nickname: "Friend", age: 26, weightKg: 70, heightCm: 170 },
  health: {
    condition: "None",
    waterTargetLiters: 3,
    proteinTargetGrams: 90,
    sleepHours: 7,
    screenHours: 8,
    mealTimes: { breakfast: "08:00", lunch: "13:00", dinner: "20:00" },
  },
  stress: { mood: 6, workload: 6 },
  activities: [
    { id: "walk", name: "Walking", color: "#22c55e" },
    { id: "workout", name: "Workout", color: "#06b6d4" },
    { id: "study", name: "Study", color: "#f59e0b" },
    { id: "coding", name: "Coding Practice", color: "#3b82f6" },
  ],
  checks: {},
  events: [],
  reminderTime: "20:00",
  monthOffset: 0,
  themeMode: "auto",
};

const FOOD_BY_CONDITION = {
  None: ["Oats", "Millets", "Sprouts", "Leafy greens", "Nuts", "Curd"],
  Diabetes: ["Whole grains", "Lentils", "Bitter gourd", "Leafy greens", "Seeds", "Greek yogurt"],
  Hypertension: ["Banana", "Spinach", "Beetroot", "Low sodium soups", "Pumpkin seeds", "Curd"],
  Thyroid: ["Iodized salt", "Eggs", "Fish", "Whole grains", "Nuts", "Dairy"],
  "Heart condition": ["Oats", "Walnuts", "Flax seed", "Avocado", "Beans", "Berries"],
  PCOS: ["High-fiber veggies", "Lean protein", "Berries", "Chickpeas", "Seeds", "Nuts"],
};

const HEALTH_CONDITIONS = Object.keys(FOOD_BY_CONDITION);

const parseStored = () => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return defaultState;
    return { ...defaultState, ...JSON.parse(raw) };
  } catch {
    return defaultState;
  }
};

const dateKey = (date) =>
  `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

const greetingByHour = (h) => {
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
};

const parseNaturalSchedule = (text, nowDate) => {
  const lower = text.toLowerCase();
  const dateMatch = text.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  const timeMatch = text.match(/\b(\d{1,2}:\d{2})\b/);
  const isBirthday = lower.includes("birthday");
  const isAnniversary = lower.includes("anniversary");
  const isMeeting = lower.includes("meeting") || lower.includes("office");
  const isTomorrow = lower.includes("tomorrow");
  const isToday = lower.includes("today");

  let eventDate = dateMatch ? new Date(dateMatch[1]) : new Date(nowDate);
  if (!dateMatch && isTomorrow) eventDate.setDate(eventDate.getDate() + 1);
  if (!dateMatch && isToday) eventDate = new Date(nowDate);

  const hasScheduleIntent =
    isBirthday ||
    isAnniversary ||
    isMeeting ||
    lower.includes("event") ||
    lower.includes("plan") ||
    lower.includes("schedule");
  if (!hasScheduleIntent) return null;

  const clean = text
    .replace(/\b(today|tomorrow|on|at|schedule|event|plan)\b/gi, "")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/, "")
    .replace(/\b\d{1,2}:\d{2}\b/, "")
    .trim();

  const title =
    clean.length > 4
      ? clean
      : isBirthday
      ? "Birthday Event"
      : isAnniversary
      ? "Anniversary Event"
      : "Planned Event";

  const type = isBirthday ? "birthday" : isAnniversary ? "anniversary" : "event";
  const date = eventDate.toISOString().slice(0, 10);
  const time = timeMatch ? timeMatch[1].padStart(5, "0") : "18:00";

  return { title, type, date, time };
};

export default function App() {
  const [state, setState] = useState(parseStored);
  const [newActivity, setNewActivity] = useState("");
  const [chatInput, setChatInput] = useState("");
  const [clock, setClock] = useState(new Date());
  const [cloudStatus, setCloudStatus] = useState("Local only");
  const [user, setUser] = useState(null);
  const [notificationsEnabled, setNotificationsEnabled] = useState(
    typeof Notification !== "undefined" && Notification.permission === "granted"
  );
  const [chat, setChat] = useState([
    {
      role: "assistant",
      message:
        "Hi! I can plan your schedule naturally. Example: 'Mom birthday tomorrow at 7:30'.",
    },
  ]);

  const { profile, health, stress, activities, checks, events, reminderTime, monthOffset, themeMode } = state;

  const baseDate = useMemo(() => {
    const d = new Date();
    d.setDate(1);
    d.setMonth(d.getMonth() + monthOffset);
    return d;
  }, [monthOffset]);

  const daysInMonth = new Date(baseDate.getFullYear(), baseDate.getMonth() + 1, 0).getDate();
  const days = useMemo(() => Array.from({ length: daysInMonth }, (_, i) => i + 1), [daysInMonth]);

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }, [state]);

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!firebaseEnabled || !auth || !db) return;
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u ?? null);
      if (!u) return;
      const snap = await getDoc(doc(db, "dashboards", u.uid));
      if (snap.exists()) {
        setState((prev) => ({ ...prev, ...snap.data() }));
      }
      setCloudStatus("Cloud synced");
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!firebaseEnabled || !db || !user) return;
    setDoc(
      doc(db, "dashboards", user.uid),
      { ...state, updatedAt: serverTimestamp() },
      { merge: true }
    )
      .then(() => setCloudStatus("Cloud synced"))
      .catch(() => setCloudStatus("Cloud sync failed"));
  }, [state, user]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
      const today = dateKey(now);

      if (hhmm >= reminderTime) {
        const missed = activities.filter((a) => !checks[`${today}-${a.id}`]).map((a) => a.name);
        if (missed.length) new Notification("Daily reminder", { body: `Pending: ${missed.join(", ")}` });
      }

      events.forEach((ev) => {
        const eventTime = new Date(`${ev.date}T${ev.time}:00`);
        const diffMins = (eventTime.getTime() - now.getTime()) / 60000;
        if (diffMins > 90 && diffMins < 120) {
          new Notification("Upcoming event", { body: `${ev.title} at ${ev.time}` });
        }
      });
    }, 60000);
    return () => clearInterval(timer);
  }, [activities, checks, events, reminderTime]);

  const resolvedTheme = useMemo(() => {
    if (themeMode !== "auto") return themeMode;
    const h = clock.getHours();
    return h >= 7 && h <= 18 ? "light" : "dark";
  }, [themeMode, clock]);

  const bmi = useMemo(() => profile.weightKg / Math.pow(profile.heightCm / 100, 2), [profile.heightCm, profile.weightKg]);
  const healthRisk = useMemo(() => {
    const bmiRisk = bmi > 30 ? 80 : bmi >= 25 ? 55 : bmi < 18.5 ? 40 : 20;
    const sleepRisk = health.sleepHours < 6 ? 80 : health.sleepHours < 7 ? 55 : 20;
    const screenRisk = health.screenHours > 10 ? 85 : health.screenHours > 8 ? 60 : 25;
    const conditionRisk = health.condition === "None" ? 20 : health.condition === "Heart condition" ? 90 : 65;
    const stressRisk = Math.round((stress.workload * 6 + (10 - stress.mood) * 4));
    return Math.round(
      bmiRisk * 0.18 +
        sleepRisk * 0.2 +
        screenRisk * 0.14 +
        conditionRisk * 0.22 +
        stressRisk * 0.18 +
        (profile.age > 45 ? 40 : 20) * 0.08
    );
  }, [bmi, health.condition, health.screenHours, health.sleepHours, profile.age, stress.mood, stress.workload]);

  const stressTrend = useMemo(
    () => [
      { week: "W1", stress: Math.max(15, healthRisk - 15) },
      { week: "W2", stress: Math.max(20, healthRisk - 8) },
      { week: "W3", stress: Math.max(20, healthRisk - 4) },
      { week: "W4", stress: healthRisk },
    ],
    [healthRisk]
  );

  const activityData = useMemo(
    () =>
      activities.map((a) => {
        let completed = 0;
        days.forEach((day) => {
          const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), day);
          if (checks[`${dateKey(d)}-${a.id}`]) completed += 1;
        });
        return { name: a.name, completed, missed: daysInMonth - completed, color: a.color };
      }),
    [activities, baseDate, checks, days, daysInMonth]
  );

  const dailyData = useMemo(
    () =>
      days.map((day) => {
        const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), day);
        const keyPrefix = dateKey(d);
        const done = activities.reduce((acc, a) => acc + (checks[`${keyPrefix}-${a.id}`] ? 1 : 0), 0);
        return { day, done };
      }),
    [activities, baseDate, checks, days]
  );

  const monthlyCompletion = useMemo(() => {
    const total = activities.length * daysInMonth;
    if (!total) return 0;
    const done = activityData.reduce((acc, a) => acc + a.completed, 0);
    return Math.round((done / total) * 100);
  }, [activities.length, activityData, daysInMonth]);

  const monthLabel = baseDate.toLocaleDateString("en-US", { month: "long", year: "numeric" });

  const update = (key, value) => setState((prev) => ({ ...prev, [key]: value }));

  const addActivity = () => {
    const name = newActivity.trim();
    if (!name) return;
    const id = `${name.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}`;
    update("activities", [...activities, { id, name, color: COLORS[activities.length % COLORS.length] }]);
    setNewActivity("");
  };

  const toggleCell = (activityId, day) => {
    const d = new Date(baseDate.getFullYear(), baseDate.getMonth(), day);
    const key = `${dateKey(d)}-${activityId}`;
    update("checks", { ...checks, [key]: !checks[key] });
  };

  const removeActivity = (id) => {
    update("activities", activities.filter((a) => a.id !== id));
    const filtered = { ...checks };
    Object.keys(filtered).forEach((k) => {
      if (k.endsWith(`-${id}`)) delete filtered[k];
    });
    update("checks", filtered);
  };

  const requestNotifications = async () => {
    if (typeof Notification === "undefined") return;
    const permission = await Notification.requestPermission();
    setNotificationsEnabled(permission === "granted");
    if (permission !== "granted") return;
    if (firebaseEnabled && user) {
      const token = await getPushToken();
      if (token && db) {
        await setDoc(doc(db, "users", user.uid), { fcmToken: token }, { merge: true });
      }
    }
  };

  const signIn = async () => {
    if (!firebaseEnabled || !auth) return;
    await signInWithPopup(auth, new GoogleAuthProvider());
  };

  const exportPdf = () => {
    const pdf = new jsPDF();
    pdf.setFontSize(16);
    pdf.text("Doctor Wellness Report", 14, 16);
    pdf.setFontSize(11);
    pdf.text(`Name: ${profile.nickname}`, 14, 24);
    pdf.text(`Generated: ${new Date().toLocaleString()}`, 14, 30);
    pdf.text(`BMI: ${bmi.toFixed(1)} | Health Risk: ${healthRisk}%`, 14, 36);

    autoTable(pdf, {
      startY: 42,
      head: [["Metric", "Value"]],
      body: [
        ["Age", String(profile.age)],
        ["Weight", `${profile.weightKg} kg`],
        ["Height", `${profile.heightCm} cm`],
        ["Condition", health.condition],
        ["Sleep", `${health.sleepHours} h`],
        ["Screen Time", `${health.screenHours} h`],
        ["Water Target", `${health.waterTargetLiters} L`],
        ["Protein Target", `${health.proteinTargetGrams} g`],
      ],
    });

    autoTable(pdf, {
      startY: pdf.lastAutoTable.finalY + 6,
      head: [["Upcoming Events", "Date", "Time"]],
      body: events.length
        ? events.map((e) => [e.title, e.date, e.time])
        : [["No events", "-", "-"]],
    });
    pdf.save("doctor-report.pdf");
  };

  const handleChat = () => {
    const text = chatInput.trim();
    if (!text) return;
    setChat((prev) => [...prev, { role: "user", message: text }]);
    setChatInput("");

    const scheduled = parseNaturalSchedule(text, clock);
    if (scheduled) {
      const next = [...events, { id: `ev-${Date.now()}`, ...scheduled }];
      update("events", next);
      const reply = `Got it ${profile.nickname}. I scheduled "${scheduled.title}" on ${scheduled.date} at ${scheduled.time}.`;
      setChat((prev) => [...prev, { role: "assistant", message: reply }]);
      return;
    }

    if (/task|today|done|completed/i.test(text)) {
      const name = text.replace(/add|task|today|done|completed/gi, "").trim() || "New Task";
      const id = `${name.toLowerCase().replace(/\s+/g, "-")}-${Date.now()}`;
      update("activities", [...activities, { id, name, color: COLORS[activities.length % COLORS.length] }]);
      setChat((prev) => [
        ...prev,
        { role: "assistant", message: `Added task "${name}" to your dashboard.` },
      ]);
      return;
    }

    setChat((prev) => [
      ...prev,
      {
        role: "assistant",
        message:
          "I can schedule events from normal text. Try: 'Team meeting tomorrow 10:30' or 'Sister birthday on 2026-08-14 at 19:00'.",
      },
    ]);
  };

  return (
    <div className={`app-shell ${resolvedTheme}`}>
      <header className="hero">
        <div>
          <h1>FutureTrack Premium</h1>
          <p>{greetingByHour(clock.getHours())}, {profile.nickname}</p>
          <p>{clock.toLocaleString()}</p>
          <p className="highlight">Do you want to add any new task you did today better than yesterday?</p>
        </div>
        <div className="hero-actions">
          <span className="pill">{monthLabel}</span>
          <span className="pill">{monthlyCompletion}% completion</span>
          <span className="pill">Cloud: {cloudStatus}</span>
          <div className="row">
            <button onClick={() => update("monthOffset", monthOffset - 1)}>Prev</button>
            <button onClick={() => update("monthOffset", monthOffset + 1)}>Next</button>
          </div>
          <div className="row">
            <button onClick={() => update("themeMode", themeMode === "auto" ? "dark" : themeMode === "dark" ? "light" : "auto")}>
              {resolvedTheme === "dark" ? <Sun size={14} /> : <Moon size={14} />} Theme: {themeMode}
            </button>
            <button onClick={exportPdf}><Download size={14} /> PDF</button>
          </div>
          <div className="row">
            {firebaseEnabled ? (
              user ? <button onClick={() => signOut(auth)}>Logout</button> : <button onClick={signIn}>Firebase Login</button>
            ) : (
              <button disabled>Firebase not configured</button>
            )}
          </div>
        </div>
      </header>

      <section className="cards two">
        <article className="card">
          <h3>Profile + Habits</h3>
          <div className="row two-col">
            <input value={profile.nickname} onChange={(e) => update("profile", { ...profile, nickname: e.target.value })} placeholder="Nickname" />
            <input type="number" value={profile.age} onChange={(e) => update("profile", { ...profile, age: Number(e.target.value) || 0 })} placeholder="Age" />
          </div>
          <div className="row two-col">
            <input type="number" value={profile.weightKg} onChange={(e) => update("profile", { ...profile, weightKg: Number(e.target.value) || 0 })} placeholder="Weight kg" />
            <input type="number" value={profile.heightCm} onChange={(e) => update("profile", { ...profile, heightCm: Number(e.target.value) || 0 })} placeholder="Height cm" />
          </div>
          <div className="row">
            <input value={newActivity} onChange={(e) => setNewActivity(e.target.value)} placeholder="Add new activity" />
            <button onClick={addActivity}><Plus size={14} /> Add</button>
          </div>
          <p className="small">BMI: {bmi.toFixed(1)} | Condition-aware foods: {FOOD_BY_CONDITION[health.condition].join(", ")}</p>
        </article>

        <article className="card">
          <h3>Reminders + Health</h3>
          <div className="row two-col">
            <input type="time" value={reminderTime} onChange={(e) => update("reminderTime", e.target.value)} />
            <button onClick={requestNotifications}><Bell size={14} /> {notificationsEnabled ? "Notifications On" : "Enable Alerts"}</button>
          </div>
          <div className="row three-col">
            {Object.entries(health.mealTimes).map(([meal, time]) => (
              <label key={meal}>{meal}
                <input type="time" value={time} onChange={(e) => update("health", { ...health, mealTimes: { ...health.mealTimes, [meal]: e.target.value } })} />
              </label>
            ))}
          </div>
          <div className="row three-col">
            <label>Condition
              <select value={health.condition} onChange={(e) => update("health", { ...health, condition: e.target.value })}>
                {HEALTH_CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </label>
            <label>Sleep(h)
              <input type="number" value={health.sleepHours} onChange={(e) => update("health", { ...health, sleepHours: Number(e.target.value) || 0 })} />
            </label>
            <label>Screen(h)
              <input type="number" value={health.screenHours} onChange={(e) => update("health", { ...health, screenHours: Number(e.target.value) || 0 })} />
            </label>
          </div>
        </article>
      </section>

      <section className="card">
        <h3>GitHub-style Daily Grid</h3>
        <div className="grid-wrap">
          <table>
            <thead>
              <tr>
                <th className="sticky">Activity</th>
                {days.map((d) => <th key={d}>{d}</th>)}
              </tr>
            </thead>
            <tbody>
              {activities.map((a) => (
                <tr key={a.id}>
                  <td className="sticky">
                    <span className="dot" style={{ background: a.color }} />{a.name}
                    <button className="icon-btn" onClick={() => removeActivity(a.id)}><Trash2 size={12} /></button>
                  </td>
                  {days.map((day) => {
                    const dt = new Date(baseDate.getFullYear(), baseDate.getMonth(), day);
                    const key = `${dateKey(dt)}-${a.id}`;
                    return (
                      <td key={key}>
                        <button className={`point ${checks[key] ? "on" : ""}`} style={{ "--dot": a.color }} onClick={() => toggleCell(a.id, day)}>
                          {checks[key] ? "✓" : ""}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="cards two">
        <article className="card">
          <h3><CalendarDays size={16} /> Event Calendar (Month)</h3>
          <div className="calendar-grid">
            {days.map((d) => {
              const dt = new Date(baseDate.getFullYear(), baseDate.getMonth(), d);
              const iso = dt.toISOString().slice(0, 10);
              const count = events.filter((e) => e.date === iso).length;
              return <div key={iso} className={`cal-day ${count ? "has" : ""}`}>{d}<small>{count ? `${count} event` : ""}</small></div>;
            })}
          </div>
          <div className="event-list">
            {events.slice(0, 6).map((e) => (
              <div key={e.id} className="event-item">{e.title} - {e.date} {e.time}</div>
            ))}
          </div>
        </article>

        <article className="card">
          <h3>Chatbot Planner (Natural Language)</h3>
          <div className="chatbox">
            {chat.map((m, i) => <div key={i} className={`msg ${m.role}`}>{m.message}</div>)}
          </div>
          <div className="row">
            <input
              value={chatInput}
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleChat()}
              placeholder="Type naturally: Dad anniversary tomorrow at 8:00"
            />
            <button onClick={handleChat}>Send</button>
          </div>
        </article>
      </section>

      <section className="cards two">
        <article className="card chart">
          <h3>Activity Completion</h3>
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={activityData}>
              <XAxis dataKey="name" hide />
              <YAxis allowDecimals={false} />
              <Tooltip />
              <Bar dataKey="completed">
                {activityData.map((x) => <Cell key={x.name} fill={x.color} />)}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </article>
        <article className="card chart">
          <h3>Done vs Missed</h3>
          <ResponsiveContainer width="100%" height={240}>
            <PieChart>
              <Pie
                data={[
                  { name: "Done", value: activityData.reduce((s, x) => s + x.completed, 0) },
                  { name: "Missed", value: activityData.reduce((s, x) => s + x.missed, 0) },
                ]}
                dataKey="value"
                outerRadius={80}
              >
                <Cell fill="#22c55e" />
                <Cell fill="#ef4444" />
              </Pie>
              <Tooltip />
            </PieChart>
          </ResponsiveContainer>
        </article>
      </section>

      <section className="cards two">
        <article className="card chart">
          <h3>Daily Trend</h3>
          <ResponsiveContainer width="100%" height={220}>
            <LineChart data={dailyData}>
              <XAxis dataKey="day" />
              <YAxis allowDecimals={false} />
              <Tooltip />
              <Line dataKey="done" stroke="#60a5fa" />
            </LineChart>
          </ResponsiveContainer>
        </article>
        <article className="card chart">
          <h3>Stress Prediction Panel</h3>
          <div className="row two-col">
            <label>Mood ({stress.mood})
              <input type="range" min="1" max="10" value={stress.mood} onChange={(e) => update("stress", { ...stress, mood: Number(e.target.value) })} />
            </label>
            <label>Workload ({stress.workload})
              <input type="range" min="1" max="10" value={stress.workload} onChange={(e) => update("stress", { ...stress, workload: Number(e.target.value) })} />
            </label>
          </div>
          <p className="small">Estimated future health risk: <strong>{healthRisk}%</strong></p>
          <ResponsiveContainer width="100%" height={160}>
            <LineChart data={stressTrend}>
              <XAxis dataKey="week" />
              <YAxis />
              <Tooltip />
              <Line dataKey="stress" stroke="#f97316" />
            </LineChart>
          </ResponsiveContainer>
        </article>
      </section>
    </div>
  );
}
