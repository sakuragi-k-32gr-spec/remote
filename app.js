// ==========================================
// グローバル変数・DOM要素
// ==========================================
let pc = null;
let dataChannel = null;
let mqttClient = null;
let lastMoveTime = 0;
let isManualDisconnect = false;
let reconnectTimer = null;

// 3D視点モードのマウス感度（速すぎる場合は 0.8、遅い場合は 2.0 などに変更）
const FPS_SENSITIVITY = 1.5;

const clientId = 'client-' + Math.random().toString(36).substring(2, 10);
const MQTT_BROKER = 'wss://broker.emqx.io:8084/mqtt';

const statusBadge = document.getElementById('status-badge');
const setupPanel = document.getElementById('setup-panel');
const viewerPanel = document.getElementById('viewer-panel');
const remoteVideo = document.getElementById('remote-video');
const videoContainer = document.getElementById('video-container');
const chatLog = document.getElementById('chat-log');
const targetPeerIdInput = document.getElementById('target-peer-id');
const targetPinInput = document.getElementById('target-pin');
const btnFpsMode = document.getElementById('btn-fps-mode');

videoContainer.setAttribute('tabindex', '0');

// 前回の接続ID・PIN復元
if (localStorage.getItem('unattended_host_id')) {
  targetPeerIdInput.value = localStorage.getItem('unattended_host_id');
}
if (localStorage.getItem('unattended_pin')) {
  targetPinInput.value = localStorage.getItem('unattended_pin');
}

function updateStatus(text, stateClass) {
  statusBadge.textContent = text;
  statusBadge.className = `badge ${stateClass}`;
}

function appendLog(sender, text) {
  const div = document.createElement('div');
  div.className = 'chat-msg';
  const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  div.innerHTML = `<span class="meta">[${time}] ${sender}:</span> <span>${text}</span>`;
  chatLog.appendChild(div);
  chatLog.scrollTop = chatLog.scrollHeight;
}

// ==========================================
// 1. 無人ホストへのWebRTC接続処理
// ==========================================
document.getElementById('btn-connect').addEventListener('click', () => {
  const hostId = targetPeerIdInput.value.trim();
  const pin = targetPinInput.value.trim();
  if (!hostId || !pin) return alert('接続IDと暗証番号を入力してください。');

  localStorage.setItem('unattended_host_id', hostId);
  localStorage.setItem('unattended_pin', pin);

  isManualDisconnect = false;
  connectToHeadlessHost(hostId, pin);
});

const btnReconnect = document.getElementById('btn-reconnect');
if (btnReconnect) {
  btnReconnect.addEventListener('click', () => {
    const hostId = targetPeerIdInput.value.trim();
    const pin = targetPinInput.value.trim();
    isManualDisconnect = false;
    connectToHeadlessHost(hostId, pin);
  });
}

async function connectToHeadlessHost(hostId, pin) {
  clearTimeout(reconnectTimer);
  cleanupConnections();
  updateStatus('ホスト呼び出し中...', 'ready');

  const topicPrefix = `p2p-rdp-headless/${hostId}`;

  pc = new RTCPeerConnection({
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  });

  pc.addTransceiver('video', { direction: 'recvonly' });

  dataChannel = pc.createDataChannel('control', { ordered: true });
  setupDataChannel();

  pc.ontrack = (event) => {
    if (event.streams && event.streams[0]) {
      remoteVideo.muted = true;
      remoteVideo.srcObject = event.streams[0];
      remoteVideo.play().catch(() => {});

      setupPanel.classList.add('hidden');
      viewerPanel.classList.remove('hidden');
      document.getElementById('role-label').textContent = `接続先: ${hostId}（無人モード）`;
      updateStatus('接続中', 'connected');
      videoContainer.focus();
      appendLog('システム', '✅ 無人ホストの画面を受信しました。');
    }
  };

  pc.onconnectionstatechange = () => {
    if (!pc) return;
    if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
      if (!isManualDisconnect) {
        updateStatus('再接続待機中...', 'ready');
        appendLog('システム', '🔄 接続が切れました。3秒後に自動再接続します...');
        reconnectTimer = setTimeout(() => connectToHeadlessHost(hostId, pin), 3000);
      }
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);

  await new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') return resolve();
    const checkState = () => {
      if (pc.iceGatheringState === 'complete') {
        pc.removeEventListener('icegatheringstatechange', checkState);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', checkState);
    setTimeout(resolve, 1500);
  });

  mqttClient = mqtt.connect(MQTT_BROKER);

  mqttClient.on('connect', () => {
    mqttClient.subscribe(`${topicPrefix}/answer/${clientId}`);
    mqttClient.subscribe(`${topicPrefix}/error/${clientId}`);

    const payload = JSON.stringify({
      sdp: pc.localDescription.sdp,
      type: pc.localDescription.type,
      pin: pin
    });
    mqttClient.publish(`${topicPrefix}/offer/${clientId}`, payload);
  });

  mqttClient.on('message', async (topic, message) => {
    const data = JSON.parse(message.toString());

    if (topic.endsWith(`/error/${clientId}`)) {
      alert('接続エラー: ' + data.error);
      isManualDisconnect = true;
      cleanupAll();
      return;
    }

    if (topic.endsWith(`/answer/${clientId}`)) {
      await pc.setRemoteDescription(new RTCSessionDescription(data));
      mqttClient.end();
    }
  });
}

function setupDataChannel() {
  dataChannel.onopen = () => {
    appendLog('システム', '✅ 遠隔操作チャネルが確立しました。');
  };
  dataChannel.onmessage = (e) => {
    const data = JSON.parse(e.data);
    if (data.type === 'chat') {
      appendLog('ホスト', data.text);
    }
  };
}

// ==========================================
// 2. 3D視点モード（Pointer Lock API）制御
// ==========================================
if (btnFpsMode) {
  btnFpsMode.addEventListener('click', () => {
    videoContainer.requestPointerLock();
  });
}

document.addEventListener('pointerlockchange', () => {
  const isLocked = document.pointerLockElement === videoContainer;
  if (btnFpsMode) {
    btnFpsMode.textContent = isLocked ? '🎮 視点ロック中 (Escで解除)' : '🎮 3D視点モード';
    btnFpsMode.classList.toggle('success', isLocked);
  }
  if (isLocked) {
    videoContainer.focus();
  }
});

// ==========================================
// 3. 座標計算＆マウス・キーボード・タッチ操作送信
// ==========================================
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

  return {
    x: Math.max(0, Math.min(1, (e.clientX - rect.left - offsetX) / renderWidth)),
    y: Math.max(0, Math.min(1, (e.clientY - rect.top - offsetY) / renderHeight))
  };
}

function sendControl(payload) {
  if (!dataChannel || dataChannel.readyState !== 'open') return;
  dataChannel.send(JSON.stringify({ type: 'control', ...payload }));
}

videoContainer.addEventListener('mousemove', (e) => {
  // 3D視点ロック中は相対移動量（movementX/Y）を送信
  if (document.pointerLockElement === videoContainer) {
    const dx = Math.round(e.movementX * FPS_SENSITIVITY);
    const dy = Math.round(e.movementY * FPS_SENSITIVITY);
    if (dx !== 0 || dy !== 0) {
      sendControl({ action: 'mousemove', relative: true, dx, dy });
    }
    return;
  }

  // 通常時は絶対座標を送信
  const now = Date.now();
  if (now - lastMoveTime < 25) return;
  lastMoveTime = now;
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'mousemove', x, y });
});

videoContainer.addEventListener('mousedown', (e) => {
  videoContainer.focus();
  if (remoteVideo.paused) remoteVideo.play().catch(() => {});

  // 3D視点ロック中は現在位置でクリック（座標移動なし）
  if (document.pointerLockElement === videoContainer) {
    sendControl({ action: 'mousedown', button: e.button });
    return;
  }

  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'mousedown', x, y, button: e.button });
});

videoContainer.addEventListener('mouseup', (e) => {
  sendControl({ action: 'mouseup', button: e.button });
});

videoContainer.addEventListener('dblclick', (e) => {
  if (document.pointerLockElement === videoContainer) {
    sendControl({ action: 'dblclick' });
    return;
  }
  const { x, y } = getNormalizedCoords(e);
  sendControl({ action: 'dblclick', x, y });
});

videoContainer.addEventListener('contextmenu', (e) => e.preventDefault());

videoContainer.addEventListener('wheel', (e) => {
  e.preventDefault();
  sendControl({ action: 'wheel', deltaY: e.deltaY, deltaX: e.deltaX });
}, { passive: false });

videoContainer.addEventListener('keydown', (e) => {
  e.preventDefault();
  sendControl({ action: 'keydown', key: e.key });
});

videoContainer.addEventListener('keyup', (e) => {
  e.preventDefault();
  sendControl({ action: 'keyup', key: e.key });
});

// タッチジェスチャー（1本指移動/タップ・2本指スクロール/右クリック・3本指スワイプ）
let touchState = {
  startX: 0, startY: 0, lastX: 0, lastY: 0,
  startTime: 0, lastTapTime: 0, fingerCount: 0,
  isDragging: false, initialPinchDist: 0, moved: false
};

function getPinchDistance(touches) {
  return Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
}

videoContainer.addEventListener('touchstart', (e) => {
  e.preventDefault();
  const now = Date.now();
  touchState.fingerCount = e.touches.length;
  touchState.startTime = now;
  touchState.moved = false;

  if (e.touches.length === 1) {
    const t = e.touches[0];
    touchState.startX = touchState.lastX = t.clientX;
    touchState.startY = touchState.lastY = t.clientY;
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
  e.preventDefault();
  touchState.moved = true;

  if (e.touches.length === 1 && touchState.fingerCount === 1) {
    const t = e.touches[0];
    const dx = Math.round((t.clientX - touchState.lastX) * FPS_SENSITIVITY);
    const dy = Math.round((t.clientY - touchState.lastY) * FPS_SENSITIVITY);
    touchState.lastX = t.clientX;
    touchState.lastY = t.clientY;
    const { x, y } = getNormalizedCoords(t);
    sendControl({ action: 'mousemove', relative: true, dx, dy, x, y });
  } else if (e.touches.length === 2) {
    const currentDist = getPinchDistance(e.touches);
    const distDiff = currentDist - touchState.initialPinchDist;
    if (Math.abs(distDiff) > 35) {
      sendControl({ action: 'zoom', delta: distDiff });
      touchState.initialPinchDist = currentDist;
    } else {
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      sendControl({ action: 'wheel', deltaX: (touchState.lastX - cx) * 3, deltaY: (touchState.lastY - cy) * 3 });
      touchState.lastX = cx;
      touchState.lastY = cy;
    }
  }
}, { passive: false });

videoContainer.addEventListener('touchend', (e) => {
  e.preventDefault();
  const now = Date.now();
  const duration = now - touchState.startTime;

  if (touchState.isDragging) {
    touchState.isDragging = false;
    sendControl({ action: 'mouseup', button: 0 });
    return;
  }

  if (!touchState.moved && duration < 250) {
    if (touchState.fingerCount === 1) {
      if (now - touchState.lastTapTime < 280) {
        sendControl({ action: 'dblclick' });
        touchState.lastTapTime = 0;
      } else {
        sendControl({ action: 'mousedown', button: 0 });
        sendControl({ action: 'mouseup', button: 0 });
        touchState.lastTapTime = now;
      }
    } else if (touchState.fingerCount === 2) {
      sendControl({ action: 'rightclick' });
    }
  } else if (touchState.fingerCount === 3 && e.changedTouches.length > 0) {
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
// 4. チャット・呼び出し・切断・全画面
// ==========================================
document.getElementById('btn-ping').addEventListener('click', () => {
  if (dataChannel && dataChannel.readyState === 'open') {
    dataChannel.send(JSON.stringify({ type: 'ping' }));
    appendLog('自分', '🔔 呼び出し音を送信しました');
  }
});

document.getElementById('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = document.getElementById('chat-input');
  const text = input.value.trim();
  if (!text || !dataChannel || dataChannel.readyState !== 'open') return;
  dataChannel.send(JSON.stringify({ type: 'chat', text }));
  appendLog('自分', text);
  input.value = '';
});

function cleanupConnections() {
  if (dataChannel) { try { dataChannel.close(); } catch (e) {} dataChannel = null; }
  if (pc) { try { pc.close(); } catch (e) {} pc = null; }
  if (mqttClient) { try { mqttClient.end(); } catch (e) {} mqttClient = null; }
}

function cleanupAll() {
  clearTimeout(reconnectTimer);
  if (document.pointerLockElement) {
    try { document.exitPointerLock(); } catch (e) {}
  }
  cleanupConnections();
  remoteVideo.srcObject = null;
  viewerPanel.classList.add('hidden');
  setupPanel.classList.remove('hidden');
  updateStatus('未接続', 'disconnected');
}

document.getElementById('btn-disconnect').addEventListener('click', () => {
  isManualDisconnect = true;
  cleanupAll();
});

document.getElementById('btn-fullscreen').addEventListener('click', () => {
  if (!document.fullscreenElement) videoContainer.requestFullscreen();
  else document.exitFullscreen();
});
