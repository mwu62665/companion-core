const state = {
  personas: [],
  templates: [],
  activePersonaId: null,
  activeTab: 'chat',
};

const $ = (sel) => document.querySelector(sel);

function showBanner(text, kind = 'error') {
  const el = $('#banner');
  el.textContent = text;
  el.className = `banner ${kind === 'info' ? 'info' : ''}`;
  if (!text) el.classList.add('hidden');
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', ...(opts.headers || {}) },
    ...opts,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

async function ensureLocalAuth() {
  const hs = await api('/v1/local-auth');
  await api('/v1/local-auth/exchange', {
    method: 'POST',
    body: JSON.stringify({ nonce: hs.nonce }),
  });
}

function setTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab').forEach((s) => s.classList.toggle('active', s.id === `tab-${tab}`));
  refreshActiveTab();
}

function renderPersonas() {
  const list = $('#personaList');
  list.innerHTML = '';
  if (!state.personas.length) {
    list.innerHTML = '<div class="muted small">No personas yet. Click "+ New" to create one.</div>';
    $('#chatPersonaTitle').textContent = 'No Persona Yet';
    $('#chatPersonaSub').textContent = 'Open Persona Studio to create your first persona from scratch.';
    return;
  }
  if (!state.activePersonaId || !state.personas.some((p) => p.id === state.activePersonaId)) {
    state.activePersonaId = state.personas[0].id;
  }
  for (const p of state.personas) {
    const btn = document.createElement('button');
    btn.className = `persona-item ${p.id === state.activePersonaId ? 'active' : ''}`;
    btn.innerHTML = `<span>${p.avatarEmoji || '🤖'}</span><span>${p.displayName}</span>`;
    btn.onclick = () => {
      state.activePersonaId = p.id;
      renderPersonas();
      refreshActiveTab();
    };
    list.appendChild(btn);
  }
  const active = state.personas.find((p) => p.id === state.activePersonaId);
  if (active) {
    $('#chatPersonaTitle').textContent = `${active.avatarEmoji || '🤖'} ${active.displayName}`;
    $('#chatPersonaSub').textContent = active.roleTitle || active.bio || `id: ${active.id}`;
  }
}

function renderTemplates() {
  const box = $('#templateButtons');
  box.innerHTML = '';
  for (const tpl of state.templates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-mini';
    btn.textContent = `Use Template: ${tpl.label}`;
    btn.onclick = () => {
      const f = $('#personaForm');
      f.displayName.value = tpl.label;
      f.id.value = tpl.templateId;
      f.roleTitle.value = tpl.roleTitle;
      f.avatarEmoji.value = tpl.avatarEmoji;
      f.bio.value = tpl.bio;
      f.coreIdentity.value = tpl.coreIdentity;
      f.speakingStyle.value = tpl.speakingStyle;
      f.values.value = (tpl.values || []).join('\n');
      f.methodology.value = tpl.methodology;
    };
    box.appendChild(btn);
  }
}

async function loadOverview() {
  const data = await api('/v1/overview');
  state.personas = data.personas || [];
  state.templates = data.templates || [];
  $('#rhythmBadge').textContent = `Phase: ${data.rhythm?.phase || 'peak'} · N1: ${data.models?.n1 || '-'}`;
  $('#statusFooter').textContent = `Personas: ${data.stats?.personasActive || 0} · KB: ${data.stats?.knowledgeActive || 0} · Schedules: ${data.stats?.schedulesEnabled || 0}`;
  if (!data.llmConfigured) {
    showBanner('COMPANION_N1_API_KEY is not set in .env — you can create personas, browse UI, and configure schedules, or add your API key for live LLM replies.', 'info');
  } else {
    showBanner('');
  }
  renderPersonas();
  renderTemplates();
  if (!state.personas.length && state.activeTab === 'chat') {
    setTab('personas');
  }
}

async function loadChat() {
  const log = $('#chatLog');
  if (!state.activePersonaId) {
    log.innerHTML = '<div class="muted">Create a persona first.</div>';
    return;
  }
  const scope = $('#chatScope').value;
  const data = await api(`/v1/messages?personaId=${encodeURIComponent(state.activePersonaId)}&privacyScope=${encodeURIComponent(scope)}`);
  log.innerHTML = '';
  if (!data.messages.length) {
    log.innerHTML = `<div class="muted">Empty ${scope} room. Send a message to start.</div>`;
    return;
  }
  for (const m of data.messages) {
    const div = document.createElement('div');
    div.className = `msg ${m.role === 'user' ? 'user' : 'assistant'}`;
    div.textContent = m.content;
    log.appendChild(div);
  }
  log.scrollTop = log.scrollHeight;
}

async function loadKnowledgeAndDiary() {
  const q = state.activePersonaId ? `?personaId=${encodeURIComponent(state.activePersonaId)}` : '';
  const [kb, diary] = await Promise.all([api(`/v1/knowledge${q}`), api(`/v1/diary${q}`)]);
  $('#kbList').innerHTML = kb.entries.length
    ? kb.entries.map((k) => `<div class="item"><div class="item-head"><strong>${k.title}</strong><span class="badge">${k.layer}</span></div><div>${k.content}</div></div>`).join('')
    : '<div class="muted small">No knowledge entries yet.</div>';
  $('#diaryList').innerHTML = diary.entries.length
    ? diary.entries.map((d) => `<div class="item"><div class="item-head"><strong>${d.title || d.kind}</strong><span class="badge">${d.kind}</span></div><div>${d.content}</div></div>`).join('')
    : '<div class="muted small">No diary entries or shared whispers yet.</div>';
}

async function loadSchedules() {
  const q = state.activePersonaId ? `?personaId=${encodeURIComponent(state.activePersonaId)}` : '';
  const data = await api(`/v1/schedules${q}`);
  const box = $('#schedList');
  box.innerHTML = data.schedules.length
    ? data.schedules
        .map(
          (s) =>
            `<div class="item"><div class="item-head"><strong>${s.title || s.id}</strong><span class="badge">${s.kind} · ${s.enabled ? 'on' : 'off'}</span></div><div class="muted small">Next: ${new Date(s.nextRunAt).toLocaleString()}</div><div>${s.wakeNote || ''}</div></div>`,
        )
        .join('')
    : '<div class="muted small">No schedules yet.</div>';
}

async function loadBoard() {
  const data = await api('/v1/board?status=open');
  const box = $('#boardList');
  box.innerHTML = '';
  if (!data.notes.length) {
    box.innerHTML = '<div class="muted small">No open board notes.</div>';
    return;
  }
  for (const n of data.notes) {
    const div = document.createElement('div');
    div.className = 'item';
    div.innerHTML = `<div class="item-head"><strong>${n.topic || '(no topic)'}</strong><span class="badge">${n.authorId} → ${n.targetId}</span></div><div>${n.content}</div>`;
    const btn = document.createElement('button');
    btn.className = 'btn-mini';
    btn.style.marginTop = '8px';
    btn.textContent = 'Resolve';
    btn.onclick = async () => {
      await api(`/v1/board/${n.id}/resolve`, { method: 'POST', body: JSON.stringify({ resolution: 'Resolved via UI' }) });
      loadBoard();
    };
    div.appendChild(btn);
    box.appendChild(div);
  }
}

function refreshActiveTab() {
  if (state.activeTab === 'chat') loadChat().catch((e) => showBanner(e.message));
  if (state.activeTab === 'goals') loadGoalsAndMethodology().catch((e) => showBanner(e.message));
  if (state.activeTab === 'learning') loadLearningAndTasks().catch((e) => showBanner(e.message));
  if (state.activeTab === 'knowledge') loadKnowledgeAndDiary().catch((e) => showBanner(e.message));
  if (state.activeTab === 'schedules') loadSchedules().catch((e) => showBanner(e.message));
  if (state.activeTab === 'board') loadBoard().catch((e) => showBanner(e.message));
}

async function loadLearningAndTasks() {
  const q = state.activePersonaId ? `?personaId=${encodeURIComponent(state.activePersonaId)}` : '';
  const [tasks, hyps, refs, quota, skills] = await Promise.all([
    api(`/v1/tasks${q}`),
    api(`/v1/learning/hypotheses${q}`),
    api(`/v1/learning/reflexion${q}`),
    api('/v1/quota'),
    api('/v1/skills'),
  ]);

  const cal = hyps.calibration || {};
  $('#learningSummary').textContent =
    `Quota: ${(Number(quota.throttle?.ratio || 0) * 100).toFixed(1)}% (${quota.throttle?.tier || 'normal'}) · `
    + `Brier Skill: ${cal.brierSkillScore ?? 'n/a'} (n=${cal.count || 0}) · Topic Skills: ${(skills.skills || []).length}`;

  const tBox = $('#taskList');
  tBox.innerHTML = '';
  if (!tasks.tasks.length) {
    tBox.innerHTML = '<div class="muted small">No Foreman tasks queued.</div>';
  } else {
    for (const t of tasks.tasks) {
      const div = document.createElement('div');
      div.className = 'item';
      div.innerHTML = `<div class="item-head"><strong>${t.title}</strong><span class="badge">${t.lane} · ${t.mode} · ${t.status}</span></div>`
        + `<div>${t.checkpointPrompt || t.resultSummary || t.instruction}</div>`;
      if (t.status === 'awaiting_owner_input') {
        const btn = document.createElement('button');
        btn.className = 'btn-mini';
        btn.style.marginTop = '6px';
        btn.textContent = 'Approve / Resume';
        btn.onclick = async () => {
          await api(`/v1/tasks/${encodeURIComponent(t.id)}/resume`, {
            method: 'POST',
            body: JSON.stringify({ ownerInput: 'Owner approved via console' }),
          });
          loadLearningAndTasks();
        };
        div.appendChild(btn);
      }
      tBox.appendChild(div);
    }
  }

  const hBox = $('#hypList');
  hBox.innerHTML = '';
  for (const h of hyps.hypotheses || []) {
    const div = document.createElement('div');
    div.className = 'item';
    div.innerHTML = `<div class="item-head"><strong>p=${h.predictedProb}</strong><span class="badge">${h.status}${h.brierScore != null ? ` · Brier ${h.brierScore}` : ''}</span></div><div>${h.statement}</div>`;
    if (h.status === 'open') {
      const row = document.createElement('div');
      row.className = 'controls';
      row.style.marginTop = '6px';
      for (const [label, val] of [['Occurred (True)', true], ['Did Not Occur (False)', false]]) {
        const b = document.createElement('button');
        b.className = 'btn-mini';
        b.textContent = label;
        b.onclick = async () => {
          await api(`/v1/learning/hypotheses/${encodeURIComponent(h.id)}/settle`, {
            method: 'POST',
            body: JSON.stringify({ actualOutcome: val }),
          });
          loadLearningAndTasks();
        };
        row.appendChild(b);
      }
      div.appendChild(row);
    }
    hBox.appendChild(div);
  }

  const rBox = $('#reflexionList');
  rBox.innerHTML = refs.notes.length
    ? refs.notes.map((n) => `<div class="item"><div class="item-head"><strong>${n.triggerCode}</strong><span class="badge">${n.severity}</span></div><div class="muted small">Mistake: ${n.mistake}</div><div>Fix: ${n.correction}</div></div>`).join('')
    : '<div class="muted small">No reflexion notes recorded yet.</div>';
}

async function loadGoalsAndMethodology() {
  if (!state.activePersonaId) {
    $('#goalList').innerHTML = '<div class="muted small">Create or select a persona first.</div>';
    $('#methRevisions').innerHTML = '';
    return;
  }
  const [gData, mData] = await Promise.all([
    api(`/v1/goals?personaId=${encodeURIComponent(state.activePersonaId)}`),
    api(`/v1/methodology?personaId=${encodeURIComponent(state.activePersonaId)}`),
  ]);
  const gBox = $('#goalList');
  gBox.innerHTML = '';
  if (!gData.goals.length) {
    gBox.innerHTML = '<div class="muted small">No active goals yet.</div>';
  } else {
    for (const g of gData.goals) {
      const div = document.createElement('div');
      div.className = 'item';
      div.innerHTML = `<div class="item-head"><strong>${g.title}</strong><span class="badge">${g.horizon} · ${g.progressPct}%</span></div>`
        + (g.acceptanceCriteria ? `<div class="muted small">Done when: ${g.acceptanceCriteria}</div>` : '');
      const btn = document.createElement('button');
      btn.className = 'btn-mini';
      btn.style.marginTop = '6px';
      btn.textContent = 'Mark Done (100%)';
      btn.onclick = async () => {
        await api(`/v1/goals/${encodeURIComponent(g.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ progressPct: 100, status: 'completed' }),
        });
        loadGoalsAndMethodology();
      };
      div.appendChild(btn);
      gBox.appendChild(div);
    }
  }

  $('#methHeading').textContent = `Methodology (v${mData.currentVersion})`;
  $('#methCurrent').textContent = mData.currentContent || '(No methodology written yet)';
  const rBox = $('#methRevisions');
  rBox.innerHTML = '';
  for (const r of mData.revisions || []) {
    const div = document.createElement('div');
    div.className = 'item';
    div.innerHTML = `<div class="item-head"><strong>v${r.version}</strong><span class="badge">${r.status}</span></div>`
      + `<div class="muted small">${r.reason || ''}</div><div>${r.content}</div>`;
    if (r.status === 'proposed') {
      const approveBtn = document.createElement('button');
      approveBtn.className = 'btn-mini';
      approveBtn.style.marginTop = '6px';
      approveBtn.textContent = 'Approve & Activate';
      approveBtn.onclick = async () => {
        await api(`/v1/methodology/${r.id}/review`, {
          method: 'POST',
          body: JSON.stringify({ verdict: 'approve', reviewNote: 'Approved in UI' }),
        });
        loadGoalsAndMethodology();
      };
      div.appendChild(approveBtn);
    } else if (r.status === 'archived') {
      const rbBtn = document.createElement('button');
      rbBtn.className = 'btn-mini';
      rbBtn.style.marginTop = '6px';
      rbBtn.textContent = `Rollback to v${r.version}`;
      rbBtn.onclick = async () => {
        await api('/v1/methodology/rollback', {
          method: 'POST',
          body: JSON.stringify({ personaId: state.activePersonaId, targetVersion: r.version }),
        });
        loadGoalsAndMethodology();
      };
      div.appendChild(rbBtn);
    }
    rBox.appendChild(div);
  }
}

// Event wiring
document.querySelectorAll('.nav-btn').forEach((b) => {
  b.onclick = () => setTab(b.dataset.tab);
});
$('#btnNewPersona').onclick = () => setTab('personas');
$('#chatScope').onchange = () => loadChat().catch((e) => showBanner(e.message));

$('#personaForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  try {
    const created = await api('/v1/personas', {
      method: 'POST',
      body: JSON.stringify({
        id: f.id.value,
        displayName: f.displayName.value,
        roleTitle: f.roleTitle.value,
        avatarEmoji: f.avatarEmoji.value,
        bio: f.bio.value,
        coreIdentity: f.coreIdentity.value,
        speakingStyle: f.speakingStyle.value,
        values: f.values.value.split('\n').map((x) => x.trim()).filter(Boolean),
        methodology: f.methodology.value,
      }),
    });
    state.activePersonaId = created.persona.id;
    f.reset();
    await loadOverview();
    setTab('chat');
  } catch (err) {
    showBanner(err.message);
  }
};

$('#chatForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const input = $('#chatInput');
  const text = input.value.trim();
  if (!text || !state.activePersonaId) return;
  input.value = '';
  try {
    await api('/v1/chat', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId,
        message: text,
        privacyScope: $('#chatScope').value,
      }),
    });
    await loadChat();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#kbForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  try {
    await api('/v1/knowledge', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId || '*',
        layer: f.layer.value,
        title: f.title.value,
        content: f.content.value,
      }),
    });
    f.reset();
    await loadKnowledgeAndDiary();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#schedForm').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!state.activePersonaId) return showBanner('Create or select a persona first.');
  const f = ev.target;
  try {
    const mins = Number(f.delayMinutes.value || 30);
    await api('/v1/schedules', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId,
        title: f.title.value,
        kind: f.kind.value,
        delayMinutes: mins,
        intervalMinutes: f.kind.value === 'recurring' ? mins : 0,
        wakeNote: f.wakeNote.value,
      }),
    });
    f.reset();
    await loadSchedules();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#boardForm').onsubmit = async (ev) => {
  ev.preventDefault();
  const f = ev.target;
  try {
    await api('/v1/board', {
      method: 'POST',
      body: JSON.stringify({
        authorId: 'owner',
        targetId: f.targetId.value || 'all',
        topic: f.topic.value,
        content: f.content.value,
      }),
    });
    f.reset();
    await loadBoard();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#goalForm').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!state.activePersonaId) return showBanner('Create or select a persona first.');
  const f = ev.target;
  try {
    await api('/v1/goals', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId,
        horizon: f.horizon.value,
        title: f.title.value,
        acceptanceCriteria: f.acceptanceCriteria.value,
        stopLoss: f.stopLoss.value,
      }),
    });
    f.reset();
    await loadGoalsAndMethodology();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#methForm').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!state.activePersonaId) return showBanner('Create or select a persona first.');
  const f = ev.target;
  try {
    await api('/v1/methodology/propose', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId,
        content: f.content.value,
        reason: f.reason.value,
        ownerExpress: true,
      }),
    });
    f.reset();
    await loadGoalsAndMethodology();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#taskForm').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!state.activePersonaId) return showBanner('Create or select a persona first.');
  const f = ev.target;
  try {
    await api('/v1/tasks', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId,
        lane: 'owner_vip',
        mode: f.mode.value,
        title: f.title.value,
        instruction: f.instruction.value,
      }),
    });
    f.reset();
    await loadLearningAndTasks();
  } catch (err) {
    showBanner(err.message);
  }
};

$('#hypForm').onsubmit = async (ev) => {
  ev.preventDefault();
  if (!state.activePersonaId) return showBanner('Create or select a persona first.');
  const f = ev.target;
  try {
    await api('/v1/learning/hypotheses', {
      method: 'POST',
      body: JSON.stringify({
        personaId: state.activePersonaId,
        statement: f.statement.value,
        predictedProb: Number(f.predictedProb.value || 0.5),
      }),
    });
    f.reset();
    await loadLearningAndTasks();
  } catch (err) {
    showBanner(err.message);
  }
};

(async () => {
  try {
    await ensureLocalAuth();
    await loadOverview();
    refreshActiveTab();
  } catch (err) {
    showBanner(err.message);
  }
})();
