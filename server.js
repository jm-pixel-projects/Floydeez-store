require('dotenv').config();
const express = require('express');
const session = require('express-session');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_FILE = path.join(__dirname, 'data', 'store.json');
const states = new Map();

function readDB() { return JSON.parse(fs.readFileSync(DB_FILE, 'utf8')); }
function writeDB(db) { fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2)); }
function makeId(prefix='FLY') { return `${prefix}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`; }
function adminOnly(req, res, next) { if (req.session && req.session.admin) return next(); return res.status(401).json({error:'Please log in as admin.'}); }

app.use(express.json({limit:'1mb'}));
app.use(express.urlencoded({extended:false}));
app.use(session({ secret: process.env.SESSION_SECRET || 'development-only-change-me', resave:false, saveUninitialized:false, cookie:{httpOnly:true,sameSite:'lax',secure:process.env.NODE_ENV==='production',maxAge:8*60*60*1000} }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/store', (req,res) => { const db=readDB(); res.json({settings:db.settings, products:db.products.filter(p=>p.active)}); });
app.post('/api/orders', (req,res) => {
  const {customerName, phone, location, items, paymentMethod, notes} = req.body || {};
  if (!customerName || !phone || !location || !Array.isArray(items) || !items.length || !paymentMethod) return res.status(400).json({error:'Please provide your name, phone, delivery location, items and payment method.'});
  const db=readDB();
  if (!db.settings.paymentMethods.includes(paymentMethod)) return res.status(400).json({error:'That payment method is currently unavailable.'});
  const orderItems=[]; let total=0;
  for (const item of items) {
    const product=db.products.find(p=>p.id===item.productId && p.active);
    const qty=Math.floor(Number(item.quantity));
    if (!product || !Number.isFinite(qty) || qty<1 || qty>99) return res.status(400).json({error:'One or more selected products or quantities are invalid.'});
    if (product.price<=0) return res.status(400).json({error:`Please contact the seller to confirm the price for ${product.name}.`});
    orderItems.push({productId:product.id,name:product.name,quantity:qty,unitPrice:product.price,lineTotal:qty*product.price}); total+=qty*product.price;
  }
  const order={id:makeId(),createdAt:new Date().toISOString(),customerName:String(customerName).trim(),phone:String(phone).trim(),location:String(location).trim(),items:orderItems,total,paymentMethod,status:'NEW',paymentStatus:paymentMethod==='Pay on Delivery'?'PAY ON DELIVERY':'AWAITING PAYMENT',notes:String(notes||'').trim()};
  db.orders.unshift(order); writeDB(db); res.status(201).json({message:'Order received.',order});
});

app.post('/api/admin/login',(req,res)=>{ if (!process.env.ADMIN_PASSWORD) return res.status(503).json({error:'Set ADMIN_PASSWORD in your .env file first.'}); if (req.body.password !== process.env.ADMIN_PASSWORD) return res.status(401).json({error:'Incorrect password.'}); req.session.admin=true; res.json({ok:true}); });
app.post('/api/admin/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.get('/api/admin/me',(req,res)=>res.json({authenticated:!!(req.session&&req.session.admin)}));
app.get('/api/admin/data',adminOnly,(req,res)=>res.json(readDB()));
app.post('/api/admin/products',adminOnly,(req,res)=>{ const db=readDB(); const p=req.body||{}; if(!p.name||!p.category||!Number.isFinite(Number(p.price))||Number(p.price)<0) return res.status(400).json({error:'Name, category and a valid price are required.'}); const product={id:makeId('P'),name:String(p.name).trim(),category:String(p.category).trim(),variant:String(p.variant||''),weight:String(p.weight||''),price:Number(p.price),description:String(p.description||''),image:String(p.image||''),active:p.active!==false,stock:Math.max(0,Number(p.stock)||0)}; db.products.push(product); writeDB(db); res.status(201).json(product); });
app.put('/api/admin/products/:id',adminOnly,(req,res)=>{ const db=readDB(); const i=db.products.findIndex(p=>p.id===req.params.id); if(i<0)return res.status(404).json({error:'Product not found.'}); const old=db.products[i], p=req.body||{}; db.products[i]={...old,...p,id:old.id,name:String(p.name??old.name).trim(),category:String(p.category??old.category).trim(),price:Number(p.price??old.price),stock:Math.max(0,Number(p.stock??old.stock)||0),active:p.active===undefined?old.active:!!p.active}; if(!db.products[i].name||!Number.isFinite(db.products[i].price)||db.products[i].price<0)return res.status(400).json({error:'Invalid product name or price.'}); writeDB(db); res.json(db.products[i]); });
app.delete('/api/admin/products/:id',adminOnly,(req,res)=>{const db=readDB();db.products=db.products.filter(p=>p.id!==req.params.id);writeDB(db);res.json({ok:true});});
app.put('/api/admin/settings',adminOnly,(req,res)=>{const db=readDB(),s=req.body||{}; db.settings={...db.settings,...s}; if(!Array.isArray(db.settings.paymentMethods)||!db.settings.paymentMethods.length)return res.status(400).json({error:'At least one payment method must be enabled.'}); db.settings.paymentMethods=db.settings.paymentMethods.map(String); writeDB(db);res.json(db.settings);});
app.get('/api/admin/orders',adminOnly,(req,res)=>res.json(readDB().orders));
app.patch('/api/admin/orders/:id',adminOnly,(req,res)=>{const db=readDB(),o=db.orders.find(x=>x.id===req.params.id);if(!o)return res.status(404).json({error:'Order not found.'});if(req.body.status)o.status=String(req.body.status);if(req.body.paymentStatus)o.paymentStatus=String(req.body.paymentStatus);writeDB(db);res.json(o);});

// WhatsApp Cloud API webhook verification.
app.get('/webhook',(req,res)=>{const mode=req.query['hub.mode'],token=req.query['hub.verify_token'],challenge=req.query['hub.challenge'];if(mode==='subscribe'&&token&&token===process.env.WHATSAPP_VERIFY_TOKEN)return res.status(200).send(challenge);res.sendStatus(403);});
app.post('/webhook',(req,res)=>{res.sendStatus(200);processWhatsAppWebhook(req.body).catch(err=>console.error('WhatsApp webhook error:',err.message));});
async function sendWhatsApp(to,text){const token=process.env.WHATSAPP_TOKEN,id=process.env.WHATSAPP_PHONE_NUMBER_ID;if(!token||!id){console.log(`[WhatsApp not connected] To ${to}: ${text}`);return;}const version=process.env.GRAPH_API_VERSION||'v26.0';const response=await fetch(`https://graph.facebook.com/${version}/${id}/messages`,{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',to,type:'text',text:{body:text}})});const data=await response.json();if(!response.ok)throw new Error(JSON.stringify(data));}
function extractText(message){if(message.text?.body)return message.text.body.trim();if(message.button?.text)return message.button.text.trim();if(message.interactive?.list_reply?.title)return message.interactive.list_reply.title.trim();if(message.interactive?.button_reply?.title)return message.interactive.button_reply.title.trim();return '';}
function menuText(db){return `Welcome to ${db.settings.storeName}!\n${db.settings.storeNotice||''}\n\nReply with:\n1 - View snacks\n2 - Place an order\n3 - Payment & delivery info\n\nYou can type MENU at any time.`;}
async function processWhatsAppWebhook(body){const entries=body.entry||[];for(const entry of entries){for(const change of entry.changes||[]){for(const msg of change.value?.messages||[]){const from=msg.from;let text=extractText(msg);const db=readDB();const lower=text.toLowerCase();let state=states.get(from)||{step:'menu'};let reply='';
 if(msg.location){state.location=`https://www.google.com/maps?q=${msg.location.latitude},${msg.location.longitude}`;state.step='payment';reply=`Location received. Choose payment: ${db.settings.paymentMethods.map((m,i)=>`${i+1} - ${m}`).join('\n')}`;}
 else if(['hi','hello','hey','menu','start','0'].includes(lower)){state={step:'menu'};reply=menuText(db);}
 else if(state.step==='menu'&&['1','2'].includes(lower)){const products=db.products.filter(p=>p.active);reply='Available snacks:\n'+products.map((p,i)=>`${i+1}. ${p.name} — ${p.price>0?`KSh ${p.price}`:'Price to be confirmed'}`).join('\n')+'\n\nReply with the product number to order.';state={step:'product',cart:[]};}
 else if(state.step==='menu'&&lower==='3'){reply=`Payment methods: ${db.settings.paymentMethods.join(', ')}.\n${db.settings.deliveryNote||''}\nReply MENU to return.`;}
 else if(state.step==='product'){const products=db.products.filter(p=>p.active);const p=products[Number(text)-1];if(!p){reply='Please reply with a valid product number, or type MENU.';}else{state.productId=p.id;state.step='quantity';reply=`${p.name} selected. How many packets would you like? Reply with a number.`;}}
 else if(state.step==='quantity'){const q=Math.floor(Number(text));if(!Number.isFinite(q)||q<1||q>99){reply='Enter a quantity from 1 to 99.';}else{const p=db.products.find(x=>x.id===state.productId);if(!p||p.price<=0){reply='This item needs a confirmed price. Please contact the seller or use the online store. Type MENU to restart.';state={step:'menu'};}else{state.quantity=q;state.step='name';reply='What name should we put on the order?';}}}
 else if(state.step==='name'){state.customerName=text;state.step='location';reply='Please share your delivery location (WhatsApp location pin) or type your estate, building and nearest landmark.';}
 else if(state.step==='location'){state.location=text;state.step='payment';reply=`Choose payment method:\n${db.settings.paymentMethods.map((m,i)=>`${i+1} - ${m}`).join('\n')}\nReply with the number.`;}
 else if(state.step==='payment'){const method=db.settings.paymentMethods[Number(text)-1]||db.settings.paymentMethods.find(m=>m.toLowerCase()===lower);if(!method){reply='Please choose one of the listed payment options.';}else{const p=db.products.find(x=>x.id===state.productId);const order={id:makeId(),createdAt:new Date().toISOString(),customerName:state.customerName,phone:from,location:state.location,items:[{productId:p.id,name:p.name,quantity:state.quantity,unitPrice:p.price,lineTotal:p.price*state.quantity}],total:p.price*state.quantity,paymentMethod:method,status:'NEW',paymentStatus:method==='Pay on Delivery'?'PAY ON DELIVERY':'AWAITING PAYMENT',notes:'Created through WhatsApp bot'};db.orders.unshift(order);writeDB(db);reply=`Thank you! Your order ${order.id} has been received.\nItem: ${p.name}\nQuantity: ${state.quantity}\nTotal: KSh ${order.total}\nPayment: ${method}\nDelivery: ${state.location}\nThe seller will contact you to confirm delivery and payment details.`;state={step:'menu'};}}
 else {reply='I did not understand that. Type MENU to see the options.';}
 states.set(from,state);await sendWhatsApp(from,reply);
 }}}}
app.get('/', (req, res) => {
  res.send('Welcome to Floydeez Store! WhatsApp Ordering System is Running.');
});
app.get('/health',(req,res)=>res.json({ok:true,service:'Floydeez Store V1.0'}));
app.listen(PORT,()=>console.log(`Floydeez Store is running at http://localhost:${PORT}`));
