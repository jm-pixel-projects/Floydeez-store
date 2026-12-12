require('dotenv').config();

const express = require('express');
const session = require('express-session');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;

app.set('trust proxy', 1);

const DB_FILE = path.join(__dirname, 'data.json');

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
    secret: process.env.SESSION_SECRET || 'change-this-secret',
    resave: false,
    saveUninitialized: false,
    cookie: {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        maxAge: 24 * 60 * 60 * 1000
    }
}));

app.use(express.static(path.join(__dirname, 'public')));

// ---------------- DATABASE ----------------

function defaultDatabase() {
    return {
        settings: {
            storeName: 'Floydeez Store',
            currency: 'KES',
            paymentMethods: ['MPESA', 'PAY_ON_DELIVERY'],
            whatsappNumber: '',
            deliveryMessage: 'Delivery location will be confirmed.'
        },
        products: [],
        orders: []
    };
}

function ensureDatabase() {
    if (!fs.existsSync(DB_FILE)) {
        fs.writeFileSync(
            DB_FILE,
            JSON.stringify(defaultDatabase(), null, 2)
        );
    }
}

function readDB() {
    ensureDatabase();

    const data = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));

    if (!Array.isArray(data.products)) data.products = [];
    if (!Array.isArray(data.orders)) data.orders = [];
    if (!data.settings) data.settings = defaultDatabase().settings;

    return data;
}

function writeDB(data) {
    const temporaryFile = DB_FILE + '.tmp';

    fs.writeFileSync(
        temporaryFile,
        JSON.stringify(data, null, 2)
    );

    fs.renameSync(temporaryFile, DB_FILE);
}

function createId(prefix) {
    return prefix + '-' +
        crypto.randomBytes(4).toString('hex').toUpperCase();
}

function isPayOnDelivery(method) {
    const value = String(method || '').toLowerCase().replace(/_/g, ' ');
    return value === 'pay on delivery';
}

// ---------------- HOMEPAGE ----------------

app.get('/', (req, res) => {
    res.send(`
        <!DOCTYPE html>
        <html>
        <head>
            <title>Floydeez Store</title>
            <meta name="viewport" content="width=device-width, initial-scale=1">
            <style>
                body {
                    font-family: Arial, sans-serif;
                    background: #f7f7f7;
                    padding: 25px;
                    text-align: center;
                }
                .box {
                    background: white;
                    padding: 25px;
                    border-radius: 12px;
                    max-width: 500px;
                    margin: 30px auto;
                }
                a {
                    display: inline-block;
                    margin: 10px;
                    color: #087443;
                }
            </style>
        </head>
        <body>
            <div class="box">
                <h1>Floydeez Store</h1>
                <p>Welcome to the Floydeez online ordering system.</p>
                <a href="/products">View Products</a>
                <a href="/health">System Status</a>
                <a href="/api/store">Store Information</a>
            </div>
        </body>
        </html>
    `);
});

// ---------------- SYSTEM STATUS ----------------

app.get('/health', (req, res) => {
    try {
        const db = readDB();

        res.json({
            status: 'OK',
            message: 'Floydeez Store is running.',
            database: 'Connected',
            products: db.products.length
        });
    } catch (error) {
        res.status(500).json({
            status: 'ERROR',
            message: error.message
        });
    }
});

// ---------------- PRODUCTS ----------------

app.get('/products', (req, res) => {
    try {
        const db = readDB();

        const products = db.products.filter(
            product => product.active !== false
        );

        res.json(products);
    } catch (error) {
        res.status(500).json({
            error: 'Could not load products.'
        });
    }
});

app.get('/api/products', (req, res) => {
    res.redirect('/products');
});

app.get('/api/store', (req, res) => {
    try {
        const db = readDB();

        res.json({
            settings: db.settings,
            products: db.products.filter(
                product => product.active !== false
            )
        });
    } catch (error) {
        res.status(500).json({
            error: 'Could not load store information.'
        });
    }
});
// ---------------- CREATE ORDER ----------------

app.post('/api/orders', (req, res) => {
    try {
        const db = readDB();

        const {
            customerName,
            phone,
            location,
            items,
            paymentMethod
        } = req.body;

        if (!customerName || !phone || !location) {
            return res.status(400).json({
                error: 'Name, phone number and delivery location are required.'
            });
        }

        if (!Array.isArray(items) || items.length === 0) {
            return res.status(400).json({
                error: 'Please add at least one product.'
            });
        }

        if (!db.settings.paymentMethods.includes(paymentMethod)) {
            return res.status(400).json({
                error: 'Selected payment method is not available.'
            });
        }

        let total = 0;
        const orderItems = [];

        for (const item of items) {
            const product = db.products.find(
                p => p.id === item.productId && p.active !== false
            );

            const quantity = Number(item.quantity);

            if (!product || !Number.isInteger(quantity) || quantity < 1) {
                return res.status(400).json({
                    error: 'Invalid product or quantity.'
                });
            }

            const price = Number(product.price);

            if (!Number.isFinite(price) || price < 0) {
                return res.status(400).json({
                    error: 'Product price is not set.'
                });
            }

            orderItems.push({
                productId: product.id,
                name: product.name,
                quantity,
                price,
                subtotal: price * quantity
            });

            total += price * quantity;
        }

        const order = {
            id: createId('FLY'),
            customerName: String(customerName).trim(),
            phone: String(phone).trim(),
            location: String(location).trim(),
            items: orderItems,
            total,
            paymentMethod,
            paymentStatus: isPayOnDelivery(paymentMethod)
                ? 'PAY ON DELIVERY'
                : 'PENDING',
            status: 'PENDING',
            createdAt: new Date().toISOString()
        };

        db.orders.push(order);
        writeDB(db);

        res.status(201).json({
            message: 'Order received successfully.',
            order
        });

    } catch (error) {
        res.status(500).json({
            error: 'Could not create order.'
        });
    }
});

// ---------------- ADMIN AUTHENTICATION ----------------

function requireAdmin(req, res, next) {
    if (!req.session || !req.session.isAdmin) {
        return res.status(401).json({
            error: 'Administrator login required.'
        });
    }

    next();
}

app.post('/admin/login', (req, res) => {
    const password = process.env.ADMIN_PASSWORD;

    if (!password) {
        return res.status(500).json({
            error: 'ADMIN_PASSWORD has not been configured.'
        });
    }

    if (req.body.password !== password) {
        return res.status(401).json({
            error: 'Incorrect password.'
        });
    }

    req.session.isAdmin = true;

    res.json({
        message: 'Login successful.'
    });
});

app.post('/admin/logout', (req, res) => {
    req.session.destroy(() => {
        res.json({
            message: 'Logged out successfully.'
        });
    });
});

app.get('/admin/me', (req, res) => {
    res.json({
        loggedIn: Boolean(req.session && req.session.isAdmin)
    });
});

// ---------------- ADMIN DATA ----------------

app.get('/admin/data', requireAdmin, (req, res) => {
    res.json(readDB());
});

// Add a product
app.post('/admin/products', requireAdmin, (req, res) => {
    try {
        const db = readDB();

        const {
            name,
            category,
            variant,
            weight,
            price,
            description,
            image,
            stock
        } = req.body;

        if (!name || !category) {
            return res.status(400).json({
                error: 'Product name and category are required.'
            });
        }

        const product = {
            id: createId('PRD'),
            name: String(name).trim(),
            category: String(category).trim(),
            variant: variant || '',
            weight: weight || '',
            price: Number(price) || 0,
            description: description || '',
            image: image || '',
            active: true,
            stock: Number(stock) || 0
        };

        db.products.push(product);
        writeDB(db);

        res.status(201).json({
            message: 'Product added.',
            product
        });

    } catch (error) {
        res.status(500).json({
            error: 'Could not add product.'
        });
    }
});

// Update a product
app.put('/admin/products/:id', requireAdmin, (req, res) => {
    try {
        const db = readDB();

        const product = db.products.find(
            p => p.id === req.params.id
        );

        if (!product) {
            return res.status(404).json({
                error: 'Product not found.'
            });
        }

        const allowedFields = [
            'name',
            'category',
            'variant',
            'weight',
            'price',
            'description',
            'image',
            'active',
            'stock'
        ];

        for (const field of allowedFields) {
            if (req.body[field] !== undefined) {
                product[field] = req.body[field];
            }
        }

        if (req.body.price !== undefined) {
            product.price = Number(req.body.price);
        }

        if (req.body.stock !== undefined) {
            product.stock = Number(req.body.stock);
        }

        writeDB(db);

        res.json({
            message: 'Product updated.',
            product
        });

    } catch (error) {
        res.status(500).json({
            error: 'Could not update product.'
        });
    }
});

// Delete a product
app.delete('/admin/products/:id', requireAdmin, (req, res) => {
    const db = readDB();

    const index = db.products.findIndex(
        p => p.id === req.params.id
    );

    if (index === -1) {
        return res.status(404).json({
            error: 'Product not found.'
        });
    }

    db.products.splice(index, 1);
    writeDB(db);

    res.json({
        message: 'Product deleted.'
    });
});

// Update store settings
app.put('/admin/settings', requireAdmin, (req, res) => {
    const db = readDB();

    db.settings = {
        ...db.settings,
        ...req.body
    };

    writeDB(db);

    res.json({
        message: 'Store settings updated.',
        settings: db.settings
    });
});

// View all orders
app.get('/admin/orders', requireAdmin, (req, res) => {
    const db = readDB();

    res.json(db.orders);
});

// Update order status or payment status
app.patch('/admin/orders/:id', requireAdmin, (req, res) => {
    const db = readDB();

    const order = db.orders.find(
        o => o.id === req.params.id
    );

    if (!order) {
        return res.status(404).json({
            error: 'Order not found.'
        });
    }

    if (req.body.status !== undefined) {
        order.status = req.body.status;
    }

    if (req.body.paymentStatus !== undefined) {
        order.paymentStatus = req.body.paymentStatus;
    }

    writeDB(db);

    res.json({
        message: 'Order updated.',
        order
    });
});
// ---------------- WHATSAPP CLOUD API ----------------

const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION || 'v26.0';

async function sendWhatsApp(to, message) {
    const token = process.env.WHATSAPP_TOKEN;
    const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;

    if (!token || !phoneId) {
        console.error('WhatsApp environment variables are missing.');
        return;
    }

    const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${phoneId}/messages`;

    const response = await fetch(url, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            messaging_product: 'whatsapp',
            to,
            type: 'text',
            text: {
                body: message
            }
        })
    });

    if (!response.ok) {
        console.error('WhatsApp API error:', await response.text());
    }
}

function getMenu() {
    return `Welcome to Floydeez Store!

Reply with a number:

1. View products
2. Place an order
3. Contact the store

Floydeez Snacks`;
}

async function processWhatsAppMessage(message) {
    const sender = message.from;
    const text = (message.text?.body || '').trim();
    const choice = text.toLowerCase();

    if (choice === 'hi' || choice === 'hello' || choice === 'menu' || choice === '0') {
        await sendWhatsApp(sender, getMenu());
        return;
    }

    if (choice === '1' || choice === 'products') {
        const db = readDB();

        const products = db.products.filter(
            p => p.active !== false
        );

        if (!products.length) {
            await sendWhatsApp(sender, 'There are currently no products available.');
            return;
        }

        const list = products.map((p, index) =>
            `${index + 1}. ${p.name} - KES ${p.price}`
        ).join('\n');

        await sendWhatsApp(
            sender,
            `OUR PRODUCTS\n\n${list}\n\nReply MENU to return to the menu.`
        );
        return;
    }

    if (choice === '2' || choice === 'order') {
        await sendWhatsApp(
            sender,
            'To place an order, please send:\n\n' +
            'Name: Your name\n' +
            'Product: Product name\n' +
            'Quantity: Number of items\n' +
            'Location: Delivery location\n\n' +
            'Example:\n' +
            'Name: John\n' +
            'Product: Coated Peanuts - Barbecue\n' +
            'Quantity: 2\n' +
            'Location: Nyeri Town\n\n' +
            'Our store team will confirm your order.'
        );
        return;
    }

    if (choice === '3' || choice === 'contact') {
        const db = readDB();

        await sendWhatsApp(
            sender,
            `Contact Floydeez Store:\n${db.settings.whatsappNumber || 'Please contact the store administrator.'}`
        );
        return;
    }

    await sendWhatsApp(
        sender,
        'I did not understand that message.\n\n' + getMenu()
    );
}

// Verify webhook with Meta
app.get('/webhook', (req, res) => {
    const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN;

    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === verifyToken && verifyToken) {
        return res.status(200).send(challenge);
    }

    res.sendStatus(403);
});

// Receive WhatsApp messages
app.post('/webhook', (req, res) => {
    res.sendStatus(200);

    try {
        const entries = req.body.entry || [];

        for (const entry of entries) {
            const changes = entry.changes || [];

            for (const change of changes) {
                const messages = change.value?.messages || [];

                for (const message of messages) {
                    if (message.type === 'text') {
                        processWhatsAppMessage(message).catch(error => {
                            console.error('WhatsApp processing error:', error);
                        });
                    }
                }
            }
        }
    } catch (error) {
        console.error('Webhook error:', error);
    }
});

// ---------------- ERROR HANDLING ----------------

app.use((req, res) => {
    res.status(404).json({
        error: 'Route not found.',
        path: req.originalUrl
    });
});

app.use((error, req, res, next) => {
    console.error(error);

    res.status(500).json({
        error: 'Internal server error.'
    });
});

// ---------------- START SERVER ----------------

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Floydeez Store is running on port ${PORT}`);
});
