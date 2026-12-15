// ==========================================
// グローバル変数・DOM要素
// ==========================================
let peer = null;
let localStream = null;
let dataConn = null;
let mediaCall = null;
let localAgentWs = null;
let isHost = false;
let lastMoveTime = 0;

const statusBadge = document.getElementById('status-badge');
const setupPanel = document.getElementById('setup-panel');
const viewerPanel = document.getElementById('viewer-panel');
const remoteVideo = document.getElementById('remote-video');
const videoContainer = document.getElementById('video-container');
const remoteCursor = document.getElementById('remote-cursor');
const chatLog = document.getElementById('chat-log');
const fixedHostIdInput = document.getElementById('fixed-host-id');
const targetPeerIdInput = document.getElementById('target-peer-id');

// 映像エリアにキーボードフォーカスを当てられるように設定
videoContainer.setAttribute('tabindex', '0');

// ==========================================
// 0. 固定IDの初期生成と復元（localStorage）
// ==========================================
function loadSavedIds() {
  let savedHostId = localStorage.getItem('p2p_fixed_host_id');
  if (!savedHostId) {
    savedHostId = 'pc-' + Math.random().toString(36).substring(2, 10);
    localStorage.setItem('p2p_fixed_host_id', savedHostId);
  }
  fixedHostIdInput.value = savedHostId;

  const savedTargetId = localStorage.getItem('p2p_last_target_id');
  if (savedTargetId) {
    targetPeerIdInput.value = savedTargetId;
  }
}
loadSavedIds();

document.getElementById('btn-save-id').addEventListener('click', () => {
  const newId = fixedHostIdInput.value.trim();
  if (!newId) return alert('IDを入力してください。');
  localStorage.setItem('p2p_fixed_host_id', newId);
  alert(`固定ID「${newId}」を保存しました。次回以降もこのIDが使われます。`);
});

function initPeer(customId = null) {
  return new Peer(customId, {
    debug: 2,
    config: {
      iceServers: [
        { urls: 'stun:stun.l.google.com:19302' },
        { urls: 'stun:stun1.l.google.com:19302' }
      ]
    }
  });
}

function updateStatus(text, stateClass) {
  statusBadge.textContent = text;
  statusBadge.className = `badge ${stateClass}`;
}

// Web Audio API による通知音生成
function playBeep(freq = 880, duration = 0.12) {
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + duration);
  } catch (e) {}
}

// チャット・システムログ出力（URLリンク＆ワンクリックコピー対応）
function appendLog(sender, text, allowCopy = false) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  const meta = document.createElement('span');
  meta.className = 'meta';
  meta.textContent = `[${time}] ${sender}:`;
  div.appendChild(meta);

  if (/^https?:\/\/\S+$/i.test(text)) {
    const link = document.createElement('a');
    link.href = text;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = text;
    div.appendChild(link);
  } else {
    const content = document.createElement('span');
    content.textContent = text;
    div.appendChild(content);
  }

  if (allowCopy) {
    const copyBtn = document.createElement('button');
    copyBtn.className = 'btn btn-xs';
    copyBtn.textContent = 'コピー';
    copyBtn.onclick = () => {
      navigator.clipboard.writeText(text);
      copyBtn.textContent = 'コピー済!';
      setTimeout(() => (copyBtn.textContent = 'コピー'), 1500);
    };
    div.appendChild(copyBtn);
  }

  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

// ローカルのPython操作エージェントへ接続（ホスト側専用）
function connectLocalAgent() {
  try {
    localAgentWs = new WebSocket('ws://127.0.0.1:8765');
    localAgentWs.onopen = () => {
      appendLog('システム', '✅ Python操作エージェント接続完了（OS全体のマウス・キーボード・ジェスチャー操作が有効）');
    };
    localAgentWs.onerror = () => {
      appendLog('システム', 'ℹ️ Pythonエージェント未起動のため、画面閲覧＆ポインター表示モードで動作します。');
      localAgentWs = null;
    };
    localAgentWs.onclose = () => {
      localAgentWs = null;
    };
  } catch (e) {
    localAgentWs = null;
  }
}

// ==========================================
// 1. ホスト側（操作されるPC）の処理
// ==========================================
document.getElementById('btn-start-host').addEventListener('click', async () => {
  const hostId = fixedHostIdInput.value.trim();
  if (!hostId) return alert('固定IDを入力してください。');
  localStorage.setItem('p2p_fixed_host_id', hostId);

  try {
    localStream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: 30 },
      audio: true
    });

    isHost = true;
    updateStatus('サーバー接続中...', 'ready');
    connectLocalAgent();
    peer = initPeer(hostId);

    peer.on('error', (err) => {
      if (err.type === 'unavailable-id') {
        alert(`ID「${hostId}」は現在他のタブまたは別PCで使用中です。別のIDに変更して保存してください。`);
      } else {
        alert('接続エラー: ' + err.type + '\n' + err.message);
      }
      cleanup();
    });

    peer.on('open', (id) => {
      document.getElementById('my-peer-id').value = id;
      document.getElementById('host-info').classList.remove('hidden');
      document.getElementById('btn-start-host').classList.add('hidden');
      updateStatus(`待機中 (ID: ${id})`, 'ready');
    });

    peer.on('connection', (conn) => {
      dataConn = conn;
      setupDataConnection();
      mediaCall = peer.call(conn.peer, localStream);

      remoteVideo.srcObject = localStream;
      remoteVideo.muted = true;
      showViewer(`ホスト（固定ID: ${hostId}）`);
      updateStatus('接続中', 'connected');
      playBeep(660, 0.2);
    });

    localStream.getVideoTracks()[0].onended = () => cleanup();
  } catch (err) {
    alert('画面共有がキャンセルされたか、許可されませんでした。\n' + err.message);
  }
});

document.getElementById('btn-copy-id').addEventListener('click', () => {
  const idInput = document.getElementById('my-peer-id');
  idInput.select();
  navigator.clipboard.writeText(idInput.value);
  alert('接続IDをコピーしました！');
});

// ==========================================
// 2. クライアント側（操作するPC・スマホ）の処理
// ==========================================
document.getElementById('btn-connect').addEventListener('click', () => {
  const targetId = targetPeerIdInput.value.trim();
  if (!targetId) return alert('接続IDを入力してください。');
  localStorage.setItem('p2p_last_target_id', targetId);

  isHost = false;
  peer = initPeer();

  peer.on('open', () => {
    updateStatus('接続試行中...', 'ready');
    dataConn = peer.connect(targetId);
    setupDataConnection();

    peer.on('call', (call) => {
      mediaCall = call;
      call.answer();
      call.on('stream', (stream) => {
        remoteVideo.srcObject = stream;
        showViewer(`クライアント（接続先: ${targetId}）`);
        updateStatus('接続中', 'connected');
        videoContainer.focus();
      });
    });
  });

  peer.on('error', (err) => {
    alert('接続エラー: ' + err.type + '\nホスト側が「画面共有を開始」しているか確認してください。');
    cleanup();
  });
});

// ==========================================
// 3. データ通信（チャット・通知音・OS遠隔操作）
// ==========================================
function setupDataConnection() {
  dataConn.on('open', () => {
    appendLog('システム', 'P2Pデータ接続が完了しました。');
  });

  dataConn.on('data', (data) => {
    if (data.type === 'chat') {
      appendLog('相手', data.text, true);
      playBeep(520, 0.1);
      return;
    }

    if (data.type === 'ping') {
      playBeep(1046, 0.25);
      appendLog('システム', '🔔 相手が呼び出し音を鳴らしました');
      return;
    }

    // ホスト側での操作イベント受信
    if (isHost && data.type === 'control') {
      // Pythonエージェントが繋がっていればOSを直接操作
      if (localAgentWs && localAgentWs.readyState === WebSocket.OPEN) {
        localAgentWs.send(JSON.stringify(data));
      }
      // 未接続時のフォールバック（仮想ポインター＆波紋表示）
      else if (data.x !== undefined && data.y !== undefined) {
        remoteCursor.classList.remove('hidden');
        remoteCursor.style.left = `${data.x * 100}%`;
        remoteCursor.style.top = `${data.y * 100}%`;

        if (data.action === 'mousedown' || data.action === 'dblclick') {
          const ripple = remoteCursor.querySelector('.cursor-ripple');
          if (ripple) {
            ripple.classList.remove('animate');
            void ripple.offsetWidth;
            ripple.classList.add('animate');
          }
          playBeep(880, 0.08);
        }
      }
    }
  });

  dataConn.on('close', () => {
    alert('相手との接続が切れました。');
    cleanup();
  });
}

// 映像上の正確な相対座標（0.0〜1.0）を計算（アスペクト比による黒帯を除外）
function getNormalizedCoords(e) {
  const rect = remoteVideo.getBoundingClientRect();
  if (!remoteVideo.videoWidth || !remoteVideo.videoHeight) {
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
    };
  }
  const videoRatio = remoteVideo.videoWidth / remoteVideo.videoHeight;
  const elementRatio = rect.width / rect.height;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (elementRatio > videoRatio) {
    renderWidth = rect.height * videoRatio;
    offsetX = (rect.width - renderWidth) / 2;
  } else {
    renderHeight = rect.width / videoRatio;
    offsetY = (rect.height - renderHeight) / 2;
  }

  const x = Math.max(0, Math.min(1, (e.clientX - rect.left - offsetX) / renderWidth));
  const y = Math.max(0, Math.min(1, (e.clientY - rect.top - offsetY) / renderHeight));
  return { x, y };
}

function sendControl(payload) {
  if (isHost || !dataConn || !dataConn.open) return;
  dataConn.send({ type: 'control', ...payload });
}

// ==========================================
// 4. PC用マウス＆キーボードイベント送信
// ==========================================
videoContainer.addEventListener('mousemove', (e) => {
  const now = Date.now();
  if (now - lastMoveTime < 25) return;
  lastMoveTime = now;
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'mousemove', x, y });
});

videoContainer.addEventListener('mousedown', (e) => {
  videoContainer.focus();
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'mousedown', x, y, button: e.button });
});

videoContainer.addEventListener('mouseup', (e) => {
  sendControl({ action: 'mouseup', button: e.button });
});

videoContainer.addEventListener('dblclick', (e) => {
  if (isHost) return;
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'dblclick', x, y });
});

videoContainer.addEventListener('contextmenu', (e) => {
  if (!isHost) e.preventDefault();
});

videoContainer.addEventListener('wheel', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'wheel', deltaY: e.deltaY, deltaX: e.deltaX });
}, { passive: false });

videoContainer.addEventListener('keydown', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'keydown', key: e.key });
});

videoContainer.addEventListener('keyup', (e) => {
  if (isHost) return;
  e.preventDefault();
  sendControl({ action: 'keyup', key: e.key });
});

// ==========================================
// 5. スマホ・タブレット用タッチジェスチャー操作
// ==========================================
let touchState = {
  startX: 0,
  startY: 0,
  lastX: 0,
  lastY: 0,
  startTime: 0,
  lastTapTime: 0,
  fingerCount: 0,
  isDragging: false,
  initialPinchDist: 0,
  moved: false
};

function getPinchDistance(touches) {
  const dx = touches[0].clientX - touches[1].clientX;
  const dy = touches[0].clientY - touches[1].clientY;
  return Math.hypot(dx, dy);
}

videoContainer.addEventListener('touchstart', (e) => {
  if (isHost) return;
  e.preventDefault();

  const now = Date.now();
  touchState.fingerCount = e.touches.length;
  touchState.startTime = now;
  touchState.moved = false;

  if (e.touches.length === 1) {
    const t = e.touches[0];
    touchState.startX = touchState.lastX = t.clientX;
    touchState.startY = touchState.lastY = t.clientY;

    // ダブルタップの2回目を離さずホールドでドラッグ開始
    if (now - touchState.lastTapTime < 280) {
      touchState.isDragging = true;
      sendControl({ action: 'mousedown', button: 0 });
    }
  } else if (e.touches.length === 2) {
    touchState.initialPinchDist = getPinchDistance(e.touches);
    touchState.lastX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
    touchState.lastY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
  } else if (e.touches.length === 3) {
    touchState.startX = e.touches[0].clientX;
    touchState.startY = e.touches[0].clientY;
  }
}, { passive: false });

videoContainer.addEventListener('touchmove', (e) => {
  if (isHost) return;
  e.preventDefault();
  touchState.moved = true;

  // 1本指スライド：トラックパッド相対移動（ドラッグ中も移動可能）
  if (e.touches.length === 1 && touchState.fingerCount === 1) {
    const t = e.touches[0];
    const dx = t.clientX - touchState.lastX;
    const dy = t.clientY - touchState.lastY;
    touchState.lastX = t.clientX;
    touchState.lastY = t.clientY;

    const { x, y } = getNormalizedCoords(t);
    sendControl({ action: 'mousemove', relative: true, dx, dy, x, y });
  }
  // 2本指：ピンチ拡大縮小 or 上下左右スクロール
  else if (e.touches.length === 2) {
    const currentDist = getPinchDistance(e.touches);
    const distDiff = currentDist - touchState.initialPinchDist;

    if (Math.abs(distDiff) > 35) {
      sendControl({ action: 'zoom', delta: distDiff });
      touchState.initialPinchDist = currentDist;
    } else {
      const currentX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const currentY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      const deltaX = (touchState.lastX - currentX) * 3;
      const deltaY = (touchState.lastY - currentY) * 3;
      touchState.lastX = currentX;
      touchState.lastY = currentY;
      sendControl({ action: 'wheel', deltaX, deltaY });
    }
  }
}, { passive: false });

videoContainer.addEventListener('touchend', (e) => {
  if (isHost) return;
  e.preventDefault();

  const now = Date.now();
  const duration = now - touchState.startTime;

  // ドラッグ終了
  if (touchState.isDragging) {
    touchState.isDragging = false;
    sendControl({ action: 'mouseup', button: 0 });
    return;
  }

  // タップ判定（指がほぼ動いていない場合）
  if (!touchState.moved && duration < 250) {
    if (touchState.fingerCount === 1) {
      if (now - touchState.lastTapTime < 280) {
        sendControl({ action: 'dblclick' }); // 1本指ダブルタップ
        touchState.lastTapTime = 0;
      } else {
        sendControl({ action: 'mousedown', button: 0 }); // 1本指タップ（現在カーソル位置をクリック）
        sendControl({ action: 'mouseup', button: 0 });
        touchState.lastTapTime = now;
      }
    } else if (touchState.fingerCount === 2) {
      sendControl({ action: 'rightclick' }); // 2本指タップ（右クリック）
    }
  }
  // 3本指スワイプ判定
  else if (touchState.fingerCount === 3 && e.changedTouches.length > 0) {
    const t = e.changedTouches[0];
    const diffX = t.clientX - touchState.startX;
    const diffY = t.clientY - touchState.startY;

    if (Math.abs(diffY) > Math.abs(diffX) && Math.abs(diffY) > 40) {
      sendControl({ action: 'gesture3', dir: diffY < 0 ? 'up' : 'down' });
    } else if (Math.abs(diffX) > 40) {
      sendControl({ action: 'gesture3', dir: diffX > 0 ? 'right' : 'left' });
    }
  }
}, { passive: false });

// ==========================================
// 6. 呼び出し音・チャット・画面制御・切断
// ==========================================
const btnPing = document.getElementById('btn-ping');
if (btnPing) {
  btnPing.addEventListener('click', () => {
    if (dataConn && dataConn.open) {
      dataConn.send({ type: 'ping' });
      appendLog('自分', '🔔 呼び出し音を送信しました');
    }
  });
}

document.getElementById('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !dataConn || !dataConn.open) return;

  dataConn.send({ type: 'chat', text });
  appendLog('自分', text, true);
  input.value = '';
});

function showViewer(roleText) {
  setupPanel.classList.add('hidden');
  viewerPanel.classList.remove('hidden');
  document.getElementById('role-label').textContent = `モード: ${roleText}`;
}

function cleanup() {
  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }
  if (mediaCall) mediaCall.close();
  if (dataConn) dataConn.close();
  if (peer) peer.destroy();
  if (localAgentWs) localAgentWs.close();

  remoteVideo.srcObject = null;
  remoteCursor.classList.add('hidden');
  viewerPanel.classList.add('hidden');
  setupPanel.classList.remove('hidden');
  document.getElementById('host-info').classList.add('hidden');
  document.getElementById('btn-start-host').classList.remove('hidden');
  updateStatus('未接続', 'disconnected');
}

document.getElementById('btn-stop-host').addEventListener('click', cleanup);
document.getElementById('btn-disconnect').addEventListener('click', cleanup);

document.getElementById('btn-fullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) {
    videoContainer.requestFullscreen();
  } else {
    document.exitFullscreen();
  }
});
