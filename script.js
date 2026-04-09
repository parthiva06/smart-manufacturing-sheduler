// ============================================================
// CONFIGURATION
// ============================================================
const API_KEY = "AIzaSyCPUN7J-U4ZX_Bt3PeXwTlilapbt7z4wBs";

const MODELS = [
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-2.0-flash-lite",
    "gemini-2.0-flash"
];

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models";

// ============================================================
// DOM Ready
// ============================================================
document.addEventListener('DOMContentLoaded', () => {

    const form             = document.getElementById('schedule-form');
    const btnSimulate      = document.getElementById('btn-simulate');
    const btnGenerate      = document.getElementById('btn-generate');
    const idleState        = document.getElementById('idle-state');
    const loadingDiv       = document.getElementById('loading');
    const loadingText      = document.getElementById('loading-text');
    const errorBox         = document.getElementById('error-box');
    const resultsDiv       = document.getElementById('results');
    const disruptionBanner = document.getElementById('disruption-banner');

    const statsRow         = document.getElementById('stats-row');
    const shiftsBlock      = document.getElementById('shifts-block');
    const machinesBlock    = document.getElementById('machines-block');
    const workersBlock     = document.getElementById('workers-block');
    const bottlenecksBlock = document.getElementById('bottlenecks-block');
    const suggestionsBlock = document.getElementById('suggestions-block');

    // Set minimum date to today
    document.getElementById('deadline').min = new Date().toISOString().split('T')[0];

    // ── Generate Schedule ──────────────────────────────────
    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        disruptionBanner.classList.add('hidden');
        await runSchedule(false);
    });

    // ── Simulate Disruption ────────────────────────────────
    btnSimulate.addEventListener('click', async () => {
        if (!form.checkValidity()) { form.reportValidity(); return; }
        const machinesInput  = document.getElementById('machines');
        const materialsInput = document.getElementById('materials');
        machinesInput.value  = Math.max(1, Math.floor(parseInt(machinesInput.value) / 2));
        materialsInput.value = "Delayed";
        disruptionBanner.classList.remove('hidden');
        await runSchedule(true);
    });

    // ============================================================
    // STEP 1 — Compute accurate numbers in JavaScript
    // ============================================================
    function computeSchedule(inputs) {
        const demand    = parseInt(inputs.demand);
        const machines  = parseInt(inputs.machines);
        const workers   = parseInt(inputs.workers);
        const deadlineDate = new Date(inputs.deadline);
        const today        = new Date();
        today.setHours(0, 0, 0, 0);

        // Production days remaining
        const msPerDay = 1000 * 60 * 60 * 24;
        const totalDays = Math.max(1, Math.ceil((deadlineDate - today) / msPerDay));

        // Shifts: 2 per day (day + night)
        const shiftsPerDay = 2;
        const totalShifts  = totalDays * shiftsPerDay;

        // Units
        const dailyTarget   = Math.ceil(demand / totalDays);
        const unitsPerShift = Math.ceil(dailyTarget / shiftsPerDay);

        // Machine split across shifts
        const machinesShift1 = Math.ceil(machines / 2);
        const machinesShift2 = Math.floor(machines / 2);

        // Estimated machine rate (units per machine per shift)
        // assume each machine produces ~unitsPerShift / machinesShift1 per shift
        const ratePerMachine = machinesShift1 > 0
            ? parseFloat((unitsPerShift / machinesShift1).toFixed(2))
            : 0;

        // Utilization: if daily target > realistic base capacity, utilization is higher
        // baseline: assume each machine can produce 10 units/shift at 80% util
        const baselineCapacity = machines * 10 * shiftsPerDay;
        const rawUtil = baselineCapacity > 0
            ? Math.round((demand / totalDays / (machines * 10)) * 100)
            : 80;
        const utilization = Math.min(99, Math.max(30, rawUtil));

        // Feasibility
        let feasibility;
        if (utilization <= 85 && inputs.materials === "Available") {
            feasibility = "On Track";
        } else if (utilization <= 95 || inputs.materials === "Limited") {
            feasibility = "At Risk";
        } else {
            feasibility = "Infeasible";
        }

        // Worker allocation per shift
        const workersShift1 = Math.ceil(workers / 2);
        const workersShift2 = Math.floor(workers / 2);

        // Worker roles (realistic proportions)
        const operators    = Math.round(workers * 0.65);
        const qc           = Math.round(workers * 0.10);
        const maintenance  = Math.round(workers * 0.10);
        const logistics    = Math.round(workers * 0.08);
        const supervision  = workers - operators - qc - maintenance - logistics;

        // Machine types (split into 2 types based on function)
        const machineTypeA = Math.ceil(machines * 0.6);
        const machineTypeB = machines - machineTypeA;
        const utilA = Math.min(99, utilization + 5);
        const utilB = Math.min(99, utilization - 5);

        return {
            demand,
            machines,
            workers,
            deadline: inputs.deadline,
            product: inputs.product,
            materials: inputs.materials,
            totalDays,
            shiftsPerDay,
            totalShifts,
            dailyTarget,
            unitsPerShift,
            utilization,
            feasibility,
            ratePerMachine,

            shifts: [
                {
                    name: "Day Shift",
                    time: "06:00 - 14:00",
                    workers: workersShift1,
                    machines: machinesShift1,
                    output_units: unitsPerShift
                },
                {
                    name: "Night Shift",
                    time: "14:00 - 22:00",
                    workers: workersShift2,
                    machines: machinesShift2,
                    output_units: dailyTarget - unitsPerShift
                }
            ],

            machine_allocation: [
                {
                    type: "Primary Assembly Machines",
                    count: machineTypeA,
                    utilization_pct: utilA,
                    units_per_day: Math.round(dailyTarget * 0.6)
                },
                {
                    type: "Secondary Processing Machines",
                    count: machineTypeB,
                    utilization_pct: utilB,
                    units_per_day: Math.round(dailyTarget * 0.4)
                }
            ],

            worker_roles: [
                { role: "Machine Operators",  count: operators },
                { role: "Quality Control",    count: qc },
                { role: "Maintenance Crew",   count: maintenance },
                { role: "Logistics",          count: logistics },
                { role: "Supervisors",        count: supervision }
            ]
        };
    }

    // ============================================================
    // STEP 2 — Build Gemini prompt using REAL computed numbers
    // ============================================================
    function buildAnalysisPrompt(calc, isDisruption) {
        const disruption = isDisruption
            ? "\n⚠️ DISRUPTION: A machine breakdown has occurred, halving machine count. Raw materials are delayed.\n"
            : "";

        return `You are an expert manufacturing consultant. Based on the EXACT production data below, identify risks and provide expert advice.

VERIFIED PRODUCTION PLAN (already calculated — do NOT change these numbers):
- Product: ${calc.product}
- Total Demand: ${calc.demand} units
- Deadline: ${calc.deadline}
- Production Days Available: ${calc.totalDays} days
- Daily Production Target: ${calc.dailyTarget} units/day
- Units Per Shift: ${calc.unitsPerShift}
- Shifts Per Day: ${calc.shiftsPerDay}
- Total Machines: ${calc.machines}
- Total Workers: ${calc.workers}
- Machine Utilization: ${calc.utilization}%
- Material Status: ${calc.materials}
- Feasibility Assessment: ${calc.feasibility}
${disruption}

Return ONLY a raw JSON object (no markdown, no code fences) with this EXACT schema:
{
  "bottlenecks": [
    {
      "name": "Short descriptive name (max 5 words)",
      "severity": "High | Medium | Low",
      "explanation": "2-3 sentence expert explanation specific to the numbers above."
    }
  ],
  "suggestions": [
    {
      "title": "Short action title (max 6 words)",
      "action": "Specific, actionable recommendation using the real data (e.g., exact shift changes, worker reallocation numbers)."
    }
  ]
}

Rules:
- Provide exactly 3 bottlenecks and exactly 4 suggestions.
- Reference real numbers from the plan (e.g., "${calc.dailyTarget} units/day", "${calc.machines} machines").
- Severity must reflect actual utilization: ${calc.utilization}% utilization.
- If materials are Delayed or Limited, at least one High severity bottleneck is required.
- Output ONLY the raw JSON object. No extra text, no markdown.`;
    }

    // ============================================================
    // Main Runner
    // ============================================================
    async function runSchedule(isDisruption) {
        if (API_KEY === "PASTE_YOUR_GEMINI_API_KEY_HERE" || !API_KEY.trim()) {
            showError("⚠️ Please add your Gemini API Key at the top of script.js");
            return;
        }

        const inputs = {
            product:   document.getElementById('product').value,
            demand:    document.getElementById('demand').value,
            deadline:  document.getElementById('deadline').value,
            machines:  document.getElementById('machines').value,
            workers:   document.getElementById('workers').value,
            materials: document.getElementById('materials').value,
        };

        showState('loading');
        setButtons(true);
        setLoadingText("🔢 Computing production schedule...");

        // STEP 1: Compute accurate numbers immediately
        const calc = computeSchedule(inputs);

        // Render the computed data right away (no AI needed for numbers)
        renderSchedulePart(calc, isDisruption);
        showState('results');

        // STEP 2: Ask Gemini only for qualitative analysis
        setLoadingText("🤖 Getting AI analysis for bottlenecks & suggestions...");
        loadingDiv.classList.remove('hidden');
        resultsDiv.style.opacity = '0.6';

        let aiData = null;
        let lastError = null;

        for (const model of MODELS) {
            try {
                setLoadingText(`🤖 AI analysis with ${model}...`);
                aiData = await callGemini(model, buildAnalysisPrompt(calc, isDisruption));
                break;
            } catch (err) {
                console.warn(`[${model}] failed:`, err.message);
                lastError = err;
                if (err.retryAfter) {
                    const retried = await retryWithCountdown(model, buildAnalysisPrompt(calc, isDisruption), err.retryAfter);
                    if (retried) { aiData = retried; break; }
                }
            }
        }

        loadingDiv.classList.add('hidden');
        resultsDiv.style.opacity = '1';

        if (aiData) {
            renderAIPart(aiData, calc);
        } else {
            // Fallback: generate rule-based analysis if AI fails
            renderFallbackAnalysis(calc, lastError);
        }

        setButtons(false);
    }

    // ============================================================
    // Retry with Countdown
    // ============================================================
    async function retryWithCountdown(model, prompt, seconds) {
        let remaining = Math.ceil(seconds);
        return new Promise((resolve) => {
            const tick = setInterval(async () => {
                if (remaining <= 0) {
                    clearInterval(tick);
                    try { resolve(await callGemini(model, prompt)); }
                    catch { resolve(null); }
                } else {
                    setLoadingText(`⏳ Rate limited — retrying in ${remaining}s...`);
                    remaining--;
                }
            }, 1000);
        });
    }

    // ============================================================
    // Gemini API Call
    // ============================================================
    async function callGemini(model, prompt) {
        const res = await fetch(`${BASE_URL}/${model}:generateContent?key=${API_KEY}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                contents: [{ parts: [{ text: prompt }] }],
                generationConfig: { temperature: 0 }   // 0 = fully deterministic
            })
        });

        const json = await res.json();
        if (!res.ok) {
            const msg = json.error?.message || `API Error ${res.status}`;
            const retryMatch = msg.match(/retry.*?(\d+(?:\.\d+)?)s/i);
            const err = new Error(msg);
            err.retryAfter = retryMatch ? parseFloat(retryMatch[1]) : null;
            throw err;
        }

        const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const cleaned = rawText.replace(/```json|```/gi, '').trim();
        try { return JSON.parse(cleaned); }
        catch {
            const m = cleaned.match(/\{[\s\S]*\}/);
            if (m) return JSON.parse(m[0]);
            throw new Error("Could not parse AI response as JSON.");
        }
    }

    // ============================================================
    // Render — Schedule part (computed, always accurate)
    // ============================================================
    function renderSchedulePart(c, isDisruption) {
        if (isDisruption) disruptionBanner.classList.remove('hidden');
        else disruptionBanner.classList.add('hidden');

        const feasColor = { 'On Track': '#16a34a', 'At Risk': '#d97706', 'Infeasible': '#dc2626' }[c.feasibility] || '#2563eb';

        // Stats
        statsRow.innerHTML = `
            ${statCard(c.totalDays,    'Production Days')}
            ${statCard(c.dailyTarget,  'Units / Day')}
            ${statCard(c.shiftsPerDay, 'Shifts / Day')}
            ${statCard(c.totalShifts,  'Total Shifts')}
            <div class="stat-card">
                <div class="stat-value" style="color:${feasColor};font-size:1rem;line-height:1.2">${c.feasibility}</div>
                <div class="stat-label">Feasibility</div>
            </div>
        `;

        // Shifts table
        shiftsBlock.innerHTML = `
            <div class="sub-title">🕐 Shift Schedule</div>
            <table class="shifts-table">
                <thead><tr>
                    <th>Shift</th><th>Time</th><th>Workers</th><th>Machines</th><th>Output (units)</th>
                </tr></thead>
                <tbody>
                    ${c.shifts.map(sh => `<tr>
                        <td><strong>${sh.name}</strong></td>
                        <td>${sh.time}</td>
                        <td>${sh.workers}</td>
                        <td>${sh.machines}</td>
                        <td><strong style="color:var(--blue-600)">${sh.output_units}</strong></td>
                    </tr>`).join('')}
                    <tr style="background:var(--slate-50);font-weight:700">
                        <td>Daily Total</td>
                        <td>—</td>
                        <td>${c.workers}</td>
                        <td>${c.machines}</td>
                        <td style="color:var(--blue-700)">${c.dailyTarget}</td>
                    </tr>
                </tbody>
            </table>
        `;

        // Machine allocation
        machinesBlock.innerHTML = `
            <div class="sub-title">⚙️ Machine Allocation</div>
            <div class="machine-grid">
                ${c.machine_allocation.map(m => {
                    const pct = Math.min(100, Math.max(0, m.utilization_pct));
                    return `<div class="machine-card">
                        <div class="machine-card-title">${m.type}</div>
                        <div class="machine-meta">Count: <strong>${m.count}</strong> &nbsp;|&nbsp; Output: <strong>${m.units_per_day} units/day</strong></div>
                        <div class="progress-label"><span>Utilization</span><span>${pct}%</span></div>
                        <div class="progress-bar-wrap">
                            <div class="progress-bar-fill" style="width:${pct}%"></div>
                        </div>
                    </div>`;
                }).join('')}
            </div>
        `;

        // Worker roles
        workersBlock.innerHTML = `
            <div class="sub-title">👷 Worker Allocation</div>
            <div class="roles-grid">
                ${c.worker_roles.map(r => `
                    <div class="role-chip">
                        <span class="role-name">${r.role}</span>
                        <span class="role-count">${r.count}</span>
                    </div>`).join('')}
            </div>
        `;

        // While AI loads, show skeleton placeholders
        bottlenecksBlock.innerHTML  = skeletonCards(3);
        suggestionsBlock.innerHTML  = skeletonCards(4);
    }

    // ============================================================
    // Render — AI analysis part (bottlenecks + suggestions)
    // ============================================================
    function renderAIPart(aiData, calc) {
        const bottles     = aiData.bottlenecks  || [];
        const suggestions = aiData.suggestions  || [];
        const sevIcons    = { High: '🔴', Medium: '🟡', Low: '🟢' };

        bottlenecksBlock.innerHTML = bottles.length > 0
            ? bottles.map(b => {
                const sev = b.severity || 'Medium';
                return `<div class="bottleneck-card severity-${sev.toLowerCase()}">
                    <div class="bottle-icon-wrap">${sevIcons[sev] || '🟡'}</div>
                    <div class="bottleneck-body">
                        <div class="bottleneck-name">
                            ${esc(b.name || 'Bottleneck')}
                            <span class="severity-badge">${sev}</span>
                        </div>
                        <div class="bottleneck-desc">${esc(b.explanation || '')}</div>
                    </div>
                </div>`;
            }).join('')
            : noData('No bottlenecks identified.');

        suggestionsBlock.innerHTML = suggestions.length > 0
            ? suggestions.map((s, i) => `
                <div class="suggestion-card">
                    <div class="suggestion-num">${i + 1}</div>
                    <div class="suggestion-body">
                        <div class="suggestion-title">${esc(s.title || `Suggestion ${i+1}`)}</div>
                        <div class="suggestion-action">${esc(s.action || '')}</div>
                    </div>
                </div>`).join('')
            : noData('No suggestions generated.');
    }

    // ============================================================
    // Fallback: rule-based analysis if AI is unavailable
    // ============================================================
    function renderFallbackAnalysis(c, apiError) {
        const isQuota = apiError?.message?.toLowerCase().includes('quota');

        // Generate rule-based bottlenecks
        const bottles = [];

        if (c.utilization >= 90) {
            bottles.push({ name: 'Near-Maximum Machine Utilization', severity: 'High',
                explanation: `At ${c.utilization}% utilization across ${c.machines} machines, there is minimal buffer for unexpected downtime. Any machine breakdown will immediately push the daily target of ${c.dailyTarget} units/day below required levels.` });
        } else if (c.utilization >= 70) {
            bottles.push({ name: 'High Machine Utilization', severity: 'Medium',
                explanation: `Running at ${c.utilization}% utilization leaves limited room for maintenance or downtime. With ${c.machines} machines targeting ${c.dailyTarget} units/day, planned maintenance windows need careful scheduling.` });
        } else {
            bottles.push({ name: 'Machine Capacity Surplus', severity: 'Low',
                explanation: `At ${c.utilization}% utilization, machines are not fully leveraged. Consider reassigning idle machines to increase buffer capacity above the ${c.dailyTarget} units/day target.` });
        }

        if (c.materials === 'Delayed') {
            bottles.push({ name: 'Raw Material Delay', severity: 'High',
                explanation: `Materials are currently delayed, which directly threatens the ability to begin or maintain production. With a deadline of ${c.deadline} and ${c.totalDays} days remaining, any delay exceeding a few days risks making the target infeasible.` });
        } else if (c.materials === 'Limited') {
            bottles.push({ name: 'Limited Raw Material Supply', severity: 'Medium',
                explanation: `Limited material availability may cause production gaps. At ${c.dailyTarget} units/day, material shortages even for 2–3 days require compensating with overtime or additional shifts.` });
        } else {
            bottles.push({ name: 'Worker Shift Fatigue Risk', severity: 'Low',
                explanation: `With ${c.workers} workers split across ${c.shiftsPerDay} daily shifts over ${c.totalDays} days, cumulative fatigue could reduce productivity. Cross-training and rotation policies are recommended.` });
        }

        if (c.totalDays < 10) {
            bottles.push({ name: 'Critical Timeline Pressure', severity: 'High',
                explanation: `Only ${c.totalDays} production days remain to produce ${c.demand} units. At ${c.dailyTarget} units/day, there is zero buffer for any disruption — missed days cannot be recovered.` });
        } else {
            bottles.push({ name: 'Quality Control Capacity', severity: 'Medium',
                explanation: `Producing ${c.dailyTarget} units/day means the quality control team must inspect all output within each shift. With only ${c.worker_roles.find(r=>r.role==='Quality Control')?.count || 'limited'} QC staff, inspection bottlenecks may cause undetected defects.` });
        }

        const suggestions = [
            { title: 'Implement Preventive Maintenance Schedule',
              action: `Schedule planned maintenance during lowest-demand periods. With ${c.machines} machines running at ${c.utilization}% utilization, each machine should have a weekly 2-hour maintenance window to prevent unscheduled breakdowns.` },
            { title: 'Add Cross-Training for Critical Roles',
              action: `Cross-train at least 20% of the ${c.workers} workers across machine operating roles. This ensures ${Math.round(c.workers * 0.2)} backup operators are available per shift to cover absenteeism.` },
            { title: 'Build a Production Buffer',
              action: `Target ${Math.round(c.dailyTarget * 1.1)} units/day (10% above the ${c.dailyTarget} minimum) in the first half of the schedule to build a buffer for the final ${Math.round(c.totalDays * 0.3)} days.` },
            { title: 'Establish Daily Production Tracking',
              action: `Track actual vs. target output every shift. If daily output falls below ${Math.round(c.dailyTarget * 0.9)} units, trigger an immediate review and authorize up to 2 hours of overtime to recover.` }
        ];

        renderAIPart({ bottlenecks: bottles, suggestions }, c);

        if (isQuota) {
            const notice = document.createElement('div');
            notice.style.cssText = 'background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:.75rem 1rem;font-size:.82rem;color:#92400e;margin-top:1rem;';
            notice.innerHTML = '⚠️ <strong>AI quota exhausted</strong> — showing rule-based analysis. <a href="https://aistudio.google.com/app/apikey" target="_blank" style="color:#1d4ed8;">Get a new key</a> for full AI analysis.';
            suggestionsBlock.appendChild(notice);
        }
    }

    // ============================================================
    // UI Helpers
    // ============================================================
    function statCard(value, label) {
        return `<div class="stat-card">
            <div class="stat-value">${value}</div>
            <div class="stat-label">${label}</div>
        </div>`;
    }

    function skeletonCards(count) {
        return Array.from({ length: count }).map(() =>
            `<div class="skeleton-card"><div class="skeleton-line wide"></div><div class="skeleton-line"></div><div class="skeleton-line short"></div></div>`
        ).join('');
    }

    function noData(msg) {
        return `<p style="color:var(--slate-400);font-style:italic;padding:.5rem 0">${msg}</p>`;
    }

    function esc(str) {
        return String(str)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;')
            .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function showState(state) {
        idleState.classList.add('hidden');
        loadingDiv.classList.add('hidden');
        errorBox.classList.add('hidden');
        resultsDiv.classList.add('hidden');
        if (state === 'loading') loadingDiv.classList.remove('hidden');
        if (state === 'results') resultsDiv.classList.remove('hidden');
        if (state === 'idle')    idleState.classList.remove('hidden');
    }

    function showError(msg) {
        errorBox.innerHTML = msg;
        errorBox.classList.remove('hidden');
        showState('error');
    }

    function setLoadingText(msg) { if (loadingText) loadingText.textContent = msg; }

    function setButtons(disabled) {
        btnGenerate.disabled = disabled;
        btnSimulate.disabled = disabled;
    }
});
