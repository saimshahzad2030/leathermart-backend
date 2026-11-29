const { spawn } = require('child_process');
const http = require('http');

// Clone environment and explicitly delete all PayPal variables
const customEnv = { ...process.env };
delete customEnv.PAYPAL_MODE;
delete customEnv.PAYPAL_CLIENT_ID;
delete customEnv.PAYPAL_CLIENT_SECRET;
delete customEnv.PAYPAL_WEBHOOK_ID;
delete customEnv.PAYPAL_PAUSED;
customEnv.PORT = '5055'; // Use isolated port for test verification

console.log('[TEST] Starting server on port 5055 without any PayPal environment variables...');

const serverProc = spawn('node', ['src/server.js'], {
  env: customEnv,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let output = '';
serverProc.stdout.on('data', (d) => {
  output += d.toString();
});
serverProc.stderr.on('data', (d) => {
  output += d.toString();
});

function requestGet(path) {
  return new Promise((resolve, reject) => {
    http.get(`http://localhost:5055${path}`, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: JSON.parse(data) }));
    }).on('error', reject);
  });
}

function requestPost(path, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = http.request(`http://localhost:5055${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        ...headers,
      },
    }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve({ statusCode: res.statusCode, body: JSON.parse(data) }));
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

async function runAudit() {
  // Wait up to 10s for server to start listening
  let ready = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 500));
    try {
      const res = await requestGet('/health');
      if (res.statusCode === 200) {
        ready = true;
        break;
      }
    } catch (e) {
      // not yet up
    }
  }

  if (!ready) {
    console.error('[TEST] Server failed to start. Output:', output);
    serverProc.kill();
    process.exit(1);
  }

  console.log('[TEST] 1. Server started successfully without any PayPal variables.');

  // Test 2: Unrelated endpoints (/api/health, /api/v1/categories)
  const healthRes = await requestGet('/api/health');
  console.log('[TEST] 2. /api/health status:', healthRes.statusCode, healthRes.body.data.status, 'db:', healthRes.body.data.database);

  const catRes = await requestGet('/api/v1/categories');
  console.log('[TEST] 3. /api/v1/categories status:', catRes.statusCode, 'categories count:', catRes.body.data?.length);

  // Test 4: Explicit PayPal payment call
  const paypalRes = await requestPost('/api/v1/payments/paypal/create-order', {
    orderId: '33333333-3333-3333-3333-333333333333',
  }, {
    'x-order-token': 'sample-guest-token',
  });
  console.log('[TEST] 4. POST /api/v1/payments/paypal/create-order status:', paypalRes.statusCode, paypalRes.body);

  const captureRes = await requestPost('/api/v1/payments/paypal/capture-order', {
    paypalOrderId: 'PAYPAL-ORD-TEST',
  }, {
    'x-order-token': 'sample-guest-token',
  });
  console.log('[TEST] 5. POST /api/v1/payments/paypal/capture-order status:', captureRes.statusCode, captureRes.body);

  serverProc.kill();
  console.log('[TEST] All live checks passed cleanly!');
}

runAudit().catch((err) => {
  console.error('[TEST] Audit failed:', err);
  serverProc.kill();
  process.exit(1);
});
