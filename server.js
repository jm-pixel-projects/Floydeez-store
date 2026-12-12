
require('dotenv').config();

const express = require('express');
const session = require('express-session');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);

const DB_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DB_DIR, 'store.json');

const states = new Map();
const processedMessages = new Set();

// ==========================================
// 1. DATABASE
// ==========================================

function createDefaultDB() {
  return {
    settings: {
      storeName: 'Floydeez Snacks',
      storeNotice: 'Welcome to Floydeez! Order your favourite snacks.',
      paymentMethods: ['M-PESA', 'Pay on Delivery'],
      deliveryNote: 'Delivery details will be confirmed by the seller.'
    },
    products: [],
    orders: []
  };
}

function ensureDatabase() {
  if (!fs.existsSync(DB_DIR)) {
    fs.mkdirSync(DB_DIR, { recursive: true });
  }

  if (!fs.existsSync(DB_FILE)) {
    writeDB(createDefaultDB());
    console.log('New store database created.');
  }
}

function readDB() {
  ensureDatabase();

  try {
    const content = fs.readFileSync(DB_FILE, 'utf8');
    const db = JSON.parse(content);
    const defaults = createDefaultDB();

    return {
      settings: {
        ...defaults.settings,
        ...(db.settings || {}),
        paymentMethods: Array.isArray(db.settings?.paymentMethods)
          ? db.settings.paymentMethods
          : defaults.settings.paymentMethods
      },
      products: Array.isArray(db.products) ? db.products : [],
      orders: Array.isArray(db.orders) ? db.orders : []
    };
  } catch (error) {
    console.error('Database read error:', error.message);
    throw new Error('Store database is invalid. Check data/store.json.');
  }
}

function writeDB(db) {
  fs.mkdirSync(DB_DIR, { recursive: true });

  const tempFile = DB_FILE + '.tmp';

  fs.writeFileSync(
    tempFile,
    JSON.stringify(db, null, 2),
    'utf8'
  );

  fs.renameSync(tempFile, DB_FILE);
}

function makeId(prefix = 'FLY') {
  return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function adminOnly(req, res, next) {
  if (req.session && req.session.admin) {
    return next();
  }

  return res.status(401).json({
    error: 'Please log in as admin.'
  });
}

// ==========================================
// 2. MIDDLEWARE
// ==========================================

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false }));

const sessionSecret =
  process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

if (!process.env.SESSION_SECRET) {
  console.warn('WARNING: Set SESSION_SECRET in Render environment variables.');
}

app.use(session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 8 * 60 * 60 * 1000
  }
}));

app.use(express.static(path.join(__dirname, 'public')));

// ==========================================
// 3. HOME AND HEALTH ROUTES
// ==========================================

app.get('/', (req, res) => {
  res.send(`
    <html>
      <head>
        <title>Floydeez Store</title>
        <meta name="viewport" content="width=device-width, initial-scale=1">
      </head>
      <body style="font-family:Arial;text-align:center;padding:40px;">
        <h1>Welcome to Floydeez Snacks!</h1>
        <p>Your WhatsApp Ordering System is Running.</p>
        <p>Visit <a href="/products">Products API</a></p>
      </body>
    </html>
  `);
});

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'Floydeez Store V1.0',
    status: 'running'
  });
});

// ==========================================
// 4. STORE AND PRODUCT ROUTES
// ==========================================

function getStoreData() {
  const db = readDB();

  return {
    settings: db.settings,
    products: db.products.filter(p => p.active)
  };
}

app.get('/api/store', (req, res) => {
  res.json(getStoreData());
});

app.get('/products', (req, res) => {
  res.json(getStoreData());
});

// ==========================================
// 5. CUSTOMER ORDER ROUTES
// ==========================================

app.post('/api/orders', (req, res) => {
  try {
    const {
      customerName,
      phone,
      location,
      items,
      paymentMethod,
      notes
    } = req.body || {};

    if (
      !customerName ||
      !phone ||
      !location ||
      !Array.isArray(items) ||
      items.length === 0 ||
      !paymentMethod
    ) {
      return res.status(400).json({
        error: 'Provide your name, phone, location, items and payment method.'
      });
    }

    const db = readDB();

    if (!db.settings.paymentMethods.includes(paymentMethod)) {
      return res.status(400).json({
        error: 'Payment method is unavailable.'
      });
    }

    const orderItems = [];
    let total = 0;

    for (const item of items) {
      const product = db.products.find(
        p => p.id === item.productId && p.active
      );

      const qty = Number(item.quantity);

      if (
        !product ||
        !Number.isInteger(qty) ||
        qty < 1 ||
        qty > 99
      ) {
        return res.status(400).json({
          error: 'Invalid product or quantity.'
        });
      }

      if (!Number.isFinite(Number(product.price)) || Number(product.price) <= 0) {
        return res.status(400).json({
          error: `Price not confirmed for ${product.name}.`
        });
      }

      const lineTotal = Number(product.price) * qty;

      orderItems.push({
        productId: product.id,
        name: product.name,
        quantity: qty,
        unitPrice: Number(product.price),
        lineTotal
      });

      total += lineTotal;
    }

    const order = {
      id: makeId(),
      createdAt: new Date().toISOString(),
      customerName: String(customerName).trim(),
      phone: String(phone).trim(),
      location: String(location).trim(),
      items: orderItems,
      total,
      paymentMethod,
      status: 'NEW',
      paymentStatus: paymentMethod.toLowerCase() === 'pay on delivery'
        ? 'PAY ON DELIVERY'
        : 'AWAITING PAYMENT',
      notes: String(notes || '').trim()
    };

    db.orders.unshift(order);
    writeDB(db);

    res.status(201).json({
      message: 'Order received successfully.',
      order
    });

  } catch (error) {
    console.error('Order error:', error.message);
    res.status(500).json({ error: 'Unable to process order.' });
  }
});

// ==========================================
// 6. ADMIN AUTHENTICATION
// ==========================================

app.post('/api/admin/login', (req, res) => {
  if (!process.env.ADMIN_PASSWORD) {
    return res.status(503).json({
      error: 'ADMIN_PASSWORD is not configured.'
    });
  }

  if (req.body.password !== process.env.ADMIN_PASSWORD) {
    return res.status(401).json({
      error: 'Incorrect password.'
    });
  }

  req.session.regenerate(error => {
    if (error) {
      return res.status(500).json({ error: 'Login failed.' });
    }

    req.session.admin = true;

    req.session.save(error => {
      if (error) {
        return res.status(500).json({ error: 'Unable to save session.' });
      }

      res.json({ ok: true, message: 'Admin login successful.' });
    });
  });
});

app.post('/api/admin/logout', (req, res) => {
  req.session.destroy(error => {
    if (error) {
      return res.status(500).json({ error: 'Logout failed.' });
    }

    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

app.get('/api/admin/me', (req, res) => {
  res.json({
    authenticated: !!(req.session && req.session.admin)
  });
});

app.get('/api/admin/data', adminOnly, (req, res) => {
  res.json(readDB());
});

// ==========================================
// 7. ADMIN PRODUCT MANAGEMENT
// ==========================================

app.post('/api/admin/products', adminOnly, (req, res) => {
  try {
    const db = readDB();
    const p = req.body || {};

    if (
      !p.name ||
      !p.category ||
      !Number.isFinite(Number(p.price)) ||
      Number(p.price) < 0
    ) {
      return res.status(400).json({
        error: 'Name, category and valid price are required.'
      });
    }

    const product = {
      id: makeId('P'),
      name: String(p.name).trim(),
      category: String(p.category).trim(),
      variant: String(p.variant || ''),
      weight: String(p.weight || ''),
      price: Number(p.price),
      description: String(p.description || ''),
      image: String(p.image || ''),
      active: p.active !== false,
      stock: Math.max(0, Number(p.stock) || 0)
    };

    db.products.push(product);
    writeDB(db);

    res.status(201).json(product);

  } catch (error) {
    console.error('Add product error:', error.message);
    res.status(500).json({ error: 'Unable to add product.' });
  }
});

app.put('/api/admin/products/:id', adminOnly, (req, res) => {
  try {
    const db = readDB();

    const index = db.products.findIndex(
      p => p.id === req.params.id
    );

    if (index === -1) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    const old = db.products[index];
    const p = req.body || {};

    const updated = {
      ...old,
      ...p,
      id: old.id,
      name: String(p.name ?? old.name).trim(),
      category: String(p.category ?? old.category).trim(),
      price: Number(p.price ?? old.price),
      stock: Math.max(0, Number(p.stock ?? old.stock) || 0),
      active: p.active === undefined ? old.active : !!p.active
    };

    if (
      !updated.name ||
      !updated.category ||
      !Number.isFinite(updated.price) ||
      updated.price < 0
    ) {
      return res.status(400).json({
        error: 'Invalid product details.'
      });
    }

    db.products[index] = updated;
    writeDB(db);

    res.json(updated);

  } catch (error) {
    console.error('Update product error:', error.message);
    res.status(500).json({ error: 'Unable to update product.' });
  }
});

app.delete('/api/admin/products/:id', adminOnly, (req, res) => {
  try {
    const db = readDB();

    const originalLength = db.products.length;

    db.products = db.products.filter(
      p => p.id !== req.params.id
    );

    if (db.products.length === originalLength) {
      return res.status(404).json({ error: 'Product not found.' });
    }

    writeDB(db);
    res.json({ ok: true, message: 'Product deleted.' });

  } catch (error) {
    console.error('Delete product error:', error.message);
    res.status(500).json({ error: 'Unable to delete product.' });
  }
});

// ==========================================
// 8. ADMIN SETTINGS
// ==========================================

app.put('/api/admin/settings', adminOnly, (req, res) => {
  try {
    const db = readDB();
    const settings = req.body || {};

    const updated = {
      ...db.settings,
      ...settings
    };

    if (
      !Array.isArray(updated.paymentMethods) ||
      updated.paymentMethods.length === 0
    ) {
      return res.status(400).json({
        error: 'At least one payment method is required.'
      });
    }

    updated.paymentMethods = updated.paymentMethods.map(String);

    db.settings = updated;
    writeDB(db);

    res.json(db.settings);

  } catch (error) {
    console.error('Settings error:', error.message);
    res.status(500).json({ error: 'Unable to update settings.' });
  }
});

// ==========================================
// 9. ADMIN ORDER MANAGEMENT
// ==========================================

app.get('/api/admin/orders', adminOnly, (req, res) => {
  res.json(readDB().orders);
});

app.patch('/api/admin/orders/:id', adminOnly, (req, res) => {
  try {
    const db = readDB();

    const order = db.orders.find(
      o => o.id === req.params.id
    );

    if (!order) {
      return res.status(404).json({ error: 'Order not found.' });
    }

    if (req.body.status !== undefined) {
      order.status = String(req.body.status);
    }

    if (req.body.paymentStatus !== undefined) {
      order.paymentStatus = String(req.body.paymentStatus);
    }

    writeDB(db);

    res.json(order);

  } catch (error) {
    console.error('Order update error:', error.message);
    res.status(500).json({ error: 'Unable to update order.' });
  }
});

// ==========================================
// 10. WHATSAPP CLOUD API
// ==========================================

app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (
    mode === 'subscribe' &&
    token &&
    token === process.env.WHATSAPP_VERIFY_TOKEN
  ) {
    return res.status(200).send(challenge);
  }

  res.sendStatus(403);
});

app.post('/webhook', (req, res) => {
  res.sendStatus(200);

  processWhatsAppWebhook(req.body).catch(error => {
    console.error('WhatsApp webhook error:', error.message);
  });
});

async function sendWhatsApp(to, message) {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!token || !phoneId) {
    console.log(`[WhatsApp not connected] To ${to}: ${message}`);
    return;
  }

  const version = process.env.GRAPH_API_VERSION || 'v26.0';

  const response = await fetch(
    `https://graph.facebook.com/${version}/${phoneId}/messages`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to,
        type: 'text',
        text: { body: message }
      })
    }
  );

  const data = await response.json();

  if (!response.ok) {
    throw new Error(JSON.stringify(data));
  }
}

function extractText(message) {
  if (message.text?.body) return message.text.body.trim();

  if (message.button?.text) return message.button.text.trim();

  if (message.interactive?.list_reply?.title) {
    return message.interactive.list_reply.title.trim();
  }

  if (message.interactive?.button_reply?.title) {
    return message.interactive.button_reply.title.trim();
  }

  return '';
}

function menuText(db) {
  return `Welcome to ${db.settings.storeName}!

${db.settings.storeNotice || ''}

Reply with:

1 - View snacks
2 - Place an order
3 - Payment and delivery information

Type MENU at any time to restart.`;
}

// ==========================================
// 11. WHATSAPP ORDERING PROCESS
// ==========================================

async function processWhatsAppWebhook(body) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      const value = change.value || {};

      for (const msg of value.messages || []) {
        const from = msg.from;

        if (!from || !msg.id) continue;

        // Prevent duplicate processing of the same webhook message.
        if (processedMessages.has(msg.id)) continue;

        processedMessages.add(msg.id);

        if (processedMessages.size > 2000) {
          const first = processedMessages.values().next().value;
          processedMessages.delete(first);
        }

        const db = readDB();

        let text = extractText(msg);
        const lower = text.toLowerCase();

        let state = states.get(from) || { step: 'menu' };
        let reply = '';

        // Customer shares WhatsApp location.
        if (msg.location) {
          state.location =
            `https://www.google.com/maps?q=${msg.location.latitude},${msg.location.longitude}`;

          if (!state.productId || !state.customerName) {
            state = { step: 'menu' };
            reply = menuText(db);
          } else {
            state.step = 'payment';

            reply = `Location received.

Choose payment method:

${db.settings.paymentMethods.map((m, i) => `${i + 1} - ${m}`).join('\n')}

Reply with the number.`;
          }
        }

        // Main menu.
        else if (
          ['hi', 'hello', 'hey', 'menu', 'start', '0'].includes(lower)
        ) {
          state = { step: 'menu' };
          reply = menuText(db);
        }

        // View snacks or start ordering.
        else if (
          state.step === 'menu' &&
          ['1', '2'].includes(lower)
        ) {
          const products = db.products.filter(p => p.active);

          if (products.length === 0) {
            reply = 'No snacks are currently available. Please try again later.';
          } else {
            reply =
              'Available Floydeez snacks:\n\n' +
              products.map((p, i) =>
                `${i + 1}. ${p.name} — ${
                  p.price > 0 ? `KSh ${p.price}` : 'Price to be confirmed'
                }`
              ).join('\n') +
              '\n\nReply with the product number to order.';

            state = { step: 'product', cart: [] };
          }
        }

        // Payment information.
        else if (state.step === 'menu' && lower === '3') {
          reply = `Payment methods: ${db.settings.paymentMethods.join(', ')}.

${db.settings.deliveryNote || ''}

Type MENU to return.`;
        }

        // Product selection.
        else if (state.step === 'product') {
          const products = db.products.filter(p => p.active);
          const number = Number(text);
          const product = Number.isInteger(number)
            ? products[number - 1]
            : null;

          if (!product) {
            reply = 'Please enter a valid product number.';
          } else {
            state.productId = product.id;
            state.step = 'quantity';

            reply = `${product.name} selected.

How many packets would you like?`;
          }
        }

        // Quantity selection.
        else if (state.step === 'quantity') {
          const quantity = Number(text);

          if (
            !Number.isInteger(quantity) ||
            quantity < 1 ||
            quantity > 99
          ) {
            reply = 'Please enter a quantity between 1 and 99.';
          } else {
            const product = db.products.find(
              p => p.id === state.productId && p.active
            );

            if (!product || product.price <= 0) {
              reply = 'This product needs a confirmed price. Please contact the seller.';
              state = { step: 'menu' };
            } else {
              state.quantity = quantity;
              state.step = 'name';

              reply = 'What name should we put on your order?';
            }
          }
        }

        // Customer name.
        else if (state.step === 'name') {
          if (!text || text.length < 2) {
            reply = 'Please enter your name.';
          } else {
            state.customerName = text;
            state.step = 'location';

            reply = 'Please share your WhatsApp delivery location or type your estate, building and nearest landmark.';
          }
        }

        // Customer delivery location.
        else if (state.step === 'location') {
          if (!text) {
            reply = 'Please share your location or type your delivery address.';
          } else {
            state.location = text;
            state.step = 'payment';

            reply = `Choose payment method:

${db.settings.paymentMethods.map((m, i) => `${i + 1} - ${m}`).join('\n')}

Reply with the number.`;
          }
        }

        // Payment selection and order creation.
        else if (state.step === 'payment') {
          const number = Number(text);

          const method = Number.isInteger(number)
            ? db.settings.paymentMethods[number - 1]
            : db.settings.paymentMethods.find(
                m => m.toLowerCase() === lower
              );

          if (!method) {
            reply = 'Please select a valid payment option.';
          } else {
            const product = db.products.find(
              p => p.id === state.productId && p.active
            );

            if (!product || product.price <= 0) {
              reply = 'Sorry, this product is currently unavailable. Type MENU to restart.';
              state = { step: 'menu' };
            } else {
              const order = {
                id: makeId(),
                createdAt: new Date().toISOString(),
                customerName: state.customerName,
                phone: from,
                location: state.location,
                items: [{
                  productId: product.id,
                  name: product.name,
                  quantity: state.quantity,
                  unitPrice: product.price,
                  lineTotal: product.price * state.quantity
                }],
                total: product.price * state.quantity,
                paymentMethod: method,
                status: 'NEW',
                paymentStatus:
                  method.toLowerCase() === 'pay on delivery'
                    ? 'PAY ON DELIVERY'
                    : 'AWAITING PAYMENT',
                notes: 'Created through WhatsApp bot'
              };

              db.orders.unshift(order);
              writeDB(db);

              reply = `Thank you for ordering from Floydeez!

Order ID: ${order.id}

Item: ${product.name}
Quantity: ${state.quantity}
Total: KSh ${order.total}

Payment: ${method}
Delivery: ${state.location}

Your order has been received. The seller will contact you to confirm delivery and payment details.`;

              state = { step: 'menu' };
            }
          }
        }

        // Unknown message.
        else {
          reply = 'Sorry, I did not understand that. Type MENU to see the available options.';
        }

        states.set(from, state);

        await sendWhatsApp(from, reply);
      }
    }
  }
}

// ==========================================
// 12. ERROR HANDLING
// ==========================================

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'Route not found.',
    requestedURL: req.originalUrl
  });
});

app.use((error, req, res, next) => {
  console.error('Server error:', error.stack || error.message);

  if (res.headersSent) {
    return next(error);
  }

  res.status(500).json({
    success: false,
    error: 'Internal server error. Please try again.'
  });
});

// ==========================================
// 13. START SERVER
// ==========================================

try {
  ensureDatabase();

  app.listen(PORT, '0.0.0.0', () => {
    console.log('================================');
    console.log('FLOYDEEZ STORE V1.0');
    console.log('================================');
    console.log(`Server running on port ${PORT}`);
    console.log('Database ready.');
    console.log('Products: /products');
    console.log('Store API: /api/store');
    console.log('Health: /health');
    console.log('================================');
  });

} catch (error) {
  console.error('FATAL STARTUP ERROR:', error);
  process.exit(1);
}
