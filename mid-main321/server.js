const express = require('express');
const session = require('express-session');
const sqlite3 = require('sqlite3').verbose();
const QRCode = require('qrcode');
const path = require('path');
const multer = require('multer');
const csv = require('csv-parser');
const fs = require('fs');
const nodemailer = require('nodemailer');

const app = express();
const db = new sqlite3.Database('./sso_system.db');
const upload = multer({ dest: 'uploads/' }); 

// --- EMAIL CONFIGURATION (PALITAN MO ITO) ---
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: 'iyong.email@gmail.com', // ⚠️ PALITAN: Totoong Gmail mo
        pass: 'xxxx xxxx xxxx xxxx'    // ⚠️ PALITAN: 16-letter App Password
    }
});

app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(session({ secret: 'pup-san-pedro-secret', resave: false, saveUninitialized: true }));

// --- DATABASE SCHEMA ---
db.serialize(() => {
    // UPDATE: May 'email' na ang mock_sis
    db.run("CREATE TABLE IF NOT EXISTS mock_sis (student_number TEXT PRIMARY KEY, name TEXT, email TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, student_number TEXT, name TEXT, email TEXT, username TEXT, password TEXT, role TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, user_id INTEGER, type TEXT, reason TEXT, status TEXT, qr_image TEXT, qr_text TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS appointments (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, time TEXT, queue_number TEXT, status TEXT)");
    
    db.run("INSERT OR IGNORE INTO users (username, password, role) VALUES ('admin', 'admin123', 'admin')");
});

// --- AUTH ROUTES ---
app.get('/', (req, res) => res.render('login', { error: null }));
app.post('/login', (req, res) => {
    const { username, password } = req.body;
    db.get("SELECT * FROM users WHERE username = ? AND password = ?", [username, password], (err, user) => {
        if (user) {
            req.session.userId = user.id;
            req.session.role = user.role;
            if (user.role === 'admin') return res.redirect('/admin');
            if (user.role === 'student') return res.redirect('/student');
        } else {
            res.render('login', { error: 'Invalid username or password' });
        }
    });
});

app.get('/register', (req, res) => res.render('register', { error: null, success: null }));

// --- UPDATED REGISTER ROUTE: MAY EMAIL CHECK ---
app.post('/register', (req, res) => {
    const { student_number, email, username, password } = req.body;
    const sisRegex = /^\d{4}-\d{5}-SP-0$/;
    if (!sisRegex.test(student_number)) return res.render('register', { error: 'Invalid Format.', success: null });

    // CROSS-CHECK: Dapat match ang ID AT EMAIL sa master list (mock_sis)
    db.get("SELECT * FROM mock_sis WHERE student_number = ? AND email = ?", [student_number, email], (err, sisRecord) => {
        if (!sisRecord) return res.render('register', { error: 'Invalid Student ID or Email mismatch!', success: null });
        
        db.get("SELECT * FROM users WHERE student_number = ?", [student_number], (err, existingUser) => {
            if (existingUser) return res.render('register', { error: 'Account already exists for this ID.', success: null });
            
            db.run("INSERT INTO users (student_number, name, email, username, password, role) VALUES (?, ?, ?, ?, ?, 'student')", 
                [student_number, sisRecord.name, email, username, password], () => {
                res.render('register', { error: null, success: `Account created! Welcome, ${sisRecord.name}.` });
            });
        });
    });
});

// --- STUDENT ROUTES ---
app.get('/student', (req, res) => {
    if (req.session.role !== 'student') return res.redirect('/');
    db.all("SELECT * FROM requests WHERE user_id = ?", [req.session.userId], (err, requests) => {
        db.all("SELECT * FROM appointments WHERE user_id = ?", [req.session.userId], (err, appointments) => {
            const notifications = requests.filter(r => r.status === 'Ready to Claim');
            res.render('student', { requests, notifications, appointments });
        });
    });
});
app.post('/student/request', (req, res) => {
    if (req.session.role !== 'student') return res.redirect('/');
    db.run("INSERT INTO requests (user_id, type, reason, status) VALUES (?, ?, ?, 'Pending')", 
        [req.session.userId, req.body.type, req.body.reason], () => res.redirect('/student'));
});
app.post('/student/appointment', (req, res) => {
    if (req.session.role !== 'student') return res.redirect('/');
    const queueNumber = `Q-${Math.floor(100 + Math.random() * 900)}`;
    db.run("INSERT INTO appointments (user_id, date, time, queue_number, status) VALUES (?, ?, ?, ?, 'Scheduled')", 
        [req.session.userId, req.body.date, req.body.time, queueNumber], () => res.redirect('/student'));
});

// --- ADMIN ROUTES ---
app.get('/admin', (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    db.all(`SELECT requests.*, users.student_number, users.name FROM requests JOIN users ON requests.user_id = users.id`, [], (err, requests) => {
        db.all(`SELECT appointments.*, users.student_number, users.name FROM appointments JOIN users ON appointments.user_id = users.id`, [], (err, queue) => {
            const stats = {
                total: requests.length,
                pending: requests.filter(r => r.status === 'Pending').length,
                approved: requests.filter(r => r.status === 'Approved').length,
                ready: requests.filter(r => r.status === 'Ready to Claim').length
            };
            res.render('admin', { requests, stats, queue });
        });
    });
});

// --- UPDATED CSV IMPORT: KASAMA NA EMAIL ---
app.post('/admin/import-csv', upload.single('csv_file'), (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    if (!req.file) return res.redirect('/admin');
    
    const results = [];
    fs.createReadStream(req.file.path)
        .pipe(csv())
        .on('data', (data) => results.push(data))
        .on('end', () => {
            const stmt = db.prepare("INSERT OR IGNORE INTO mock_sis (student_number, name, email) VALUES (?, ?, ?)");
            results.forEach(row => { 
                if (row.student_number && row.name && row.email) {
                    stmt.run(row.student_number, row.name, row.email); 
                } 
            });
            stmt.finalize();
            fs.unlinkSync(req.file.path);
            res.redirect('/admin');
        });
});

// Admin Approval & Claim Actions
app.post('/admin/approve/:id', async (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    const qrString = `PUP-SP-VERIFIED-REQ-${req.params.id}-${Date.now()}`; 
    const qrImage = await QRCode.toDataURL(qrString); 
    db.get("SELECT users.email, users.name, requests.type FROM requests JOIN users ON requests.user_id = users.id WHERE requests.id = ?", [req.params.id], (err, userReq) => {
        db.run("UPDATE requests SET status = 'Approved', qr_image = ?, qr_text = ? WHERE id = ?", [qrImage, qrString, req.params.id], () => {
            if (userReq && userReq.email) {
                transporter.sendMail({
                    from: 'PUP San Pedro SSO <no-reply@pup.edu.ph>',
                    to: userReq.email,
                    subject: 'Document Request Approved',
                    text: `Good day, ${userReq.name}! Your request for ${userReq.type} has been APPROVED.`
                });
            }
            res.redirect('/admin');
        });
    });
});

app.post('/admin/claim/:id', (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    db.get("SELECT users.email, users.name, requests.type FROM requests JOIN users ON requests.user_id = users.id WHERE requests.id = ?", [req.params.id], (err, userReq) => {
        db.run("UPDATE requests SET status = 'Ready to Claim' WHERE id = ?", [req.params.id], () => {
            if (userReq && userReq.email) {
                transporter.sendMail({
                    from: 'PUP San Pedro SSO <no-reply@pup.edu.ph>',
                    to: userReq.email,
                    subject: 'Document Ready to Claim',
                    text: `Hello ${userReq.name}, your ${userReq.type} is now READY TO CLAIM.`
                });
            }
            res.redirect('/admin');
        });
    });
});

app.post('/admin/serve-queue/:id', (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    db.run("UPDATE appointments SET status = 'Completed' WHERE id = ?", [req.params.id], () => res.redirect('/admin'));
});

app.get('/admin/scanner', (req, res) => { if (req.session.role !== 'admin') return res.redirect('/'); res.render('scanner'); });
app.post('/api/verify', (req, res) => {
    const { qr_text } = req.body;
    db.get(`SELECT requests.*, users.student_number, users.name FROM requests JOIN users ON requests.user_id = users.id WHERE qr_text = ?`, [qr_text], (err, request) => {
        if (request) { res.json({ success: true, request }); } 
        else { res.json({ success: false, message: "WARNING: Document Not Found or Forged!" }); }
    });
});
app.get('/logout', (req, res) => { req.session.destroy(); res.redirect('/'); });

app.listen(3000, () => console.log('SSO System complete and running on http://localhost:3000'));