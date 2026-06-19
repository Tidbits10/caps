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

// --- EMAIL CONFIGURATION ---
const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
        user: 'elmerroncales904@gmail.com', 
        pass: 'uxgjlneszbjravcp'    
    }
});

app.set('view engine', 'ejs');
app.use(express.urlencoded({ extended: true }));
app.use(express.json()); 
app.use(express.static(path.join(__dirname, 'public')));
app.use(session({ secret: 'pup-san-pedro-secret', resave: false, saveUninitialized: true }));

// --- DATABASE SCHEMA ---
db.serialize(() => {
    db.run("CREATE TABLE IF NOT EXISTS mock_sis (student_number TEXT PRIMARY KEY, name TEXT, email TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, student_number TEXT, name TEXT, email TEXT, username TEXT, password TEXT, role TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, user_id INTEGER, type TEXT, reason TEXT, status TEXT, qr_image TEXT, qr_text TEXT, remarks TEXT, date_requested TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS appointments (id INTEGER PRIMARY KEY, user_id INTEGER, date TEXT, time TEXT, queue_number TEXT, status TEXT)");
    db.run("CREATE TABLE IF NOT EXISTS audit_logs (id INTEGER PRIMARY KEY, admin_username TEXT, action TEXT, timestamp DATETIME DEFAULT CURRENT_TIMESTAMP)");

    // Auto-add column for older databases
    db.run("ALTER TABLE requests ADD COLUMN date_requested TEXT", (err) => {});

    db.run("INSERT OR IGNORE INTO users (email, username, password, role) VALUES ('admin@pup.edu.ph', 'admin', 'admin123', 'admin')");
});

const logActivity = (username, action) => {
    db.run("INSERT INTO audit_logs (admin_username, action) VALUES (?, ?)", [username, action]);
};

// --- AUTH ROUTES ---
app.get('/', (req, res) => res.render('login', { error: null }));

app.post('/login', (req, res) => {
    const login_id = req.body.email; 
    const password = req.body.password;
    db.get("SELECT * FROM users WHERE (email = ? OR username = ?) AND password = ?", [login_id, login_id, password], (err, user) => {
        if (user) {
            req.session.userId = user.id;
            req.session.role = user.role;
            req.session.username = user.username || user.email; 
            
            if (user.role === 'admin') {
                logActivity(user.username, 'Admin logged in');
                return res.redirect('/admin');
            }
            if (user.role === 'student') return res.redirect('/student');
        } else {
            res.render('login', { error: 'Invalid Email/Username or Password' });
        }
    });
});

app.get('/register', (req, res) => res.render('register', { error: null, success: null }));
app.post('/register', (req, res) => {
    const { student_number, email, username, password } = req.body;
    const sisRegex = /^\d{4}-\d{5}-SP-0$/;
    if (!sisRegex.test(student_number)) return res.render('register', { error: 'Invalid Format.', success: null });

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

app.get('/forgot-password', (req, res) => res.render('forgot-password', { error: null, success: null }));
app.post('/forgot-password', (req, res) => {
    const { student_number, email } = req.body;
    db.get("SELECT * FROM users WHERE student_number = ? AND email = ?", [student_number, email], (err, user) => {
        if (!user) return res.render('forgot-password', { error: 'Invalid Student ID or Email.', success: null });
        
        const tempPassword = Math.random().toString(36).slice(-8);
        db.run("UPDATE users SET password = ? WHERE id = ?", [tempPassword, user.id], () => {
            transporter.sendMail({
                from: 'PUP San Pedro SSO <no-reply@pup.edu.ph>',
                to: email,
                subject: 'SSO Password Reset',
                text: `Hello ${user.name},\n\nYour password has been reset. Your new temporary password is: ${tempPassword}\n\nPlease login using this password.`
            });
            res.render('forgot-password', { error: null, success: 'Temporary password sent to your email!' });
        });
    });
});

// --- STUDENT ROUTES ---
app.get('/student', (req, res) => {
    if (req.session.role !== 'student') return res.redirect('/');
    
    const query = "SELECT * FROM requests WHERE user_id = ? ORDER BY CASE WHEN status = 'Ready to Claim' THEN 1 ELSE 2 END, id DESC";
    
    db.all(query, [req.session.userId], (err, requests) => {
        db.all("SELECT * FROM appointments WHERE user_id = ? ORDER BY id DESC", [req.session.userId], (err, appointments) => {
            const notifications = requests.filter(r => r.status === 'Ready to Claim');
            res.render('student', { requests, notifications, appointments });
        });
    });
});

app.post('/student/request', (req, res) => {
    if (req.session.role !== 'student') return res.redirect('/');
    const dateReq = new Date().toLocaleString('en-US', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' });
    
    db.run("INSERT INTO requests (user_id, type, reason, status, date_requested) VALUES (?, ?, ?, 'Pending', ?)", 
        [req.session.userId, req.body.type, req.body.reason, dateReq], () => res.redirect('/student'));
});

app.post('/student/appointment', (req, res) => {
    if (req.session.role !== 'student') return res.redirect('/');
    const queueNumber = `Q-${Math.floor(100 + Math.random() * 900)}`;
    db.run("INSERT INTO appointments (user_id, date, time, queue_number, status) VALUES (?, ?, ?, ?, 'Scheduled')", 
        [req.session.userId, req.body.date, req.body.time, queueNumber], () => res.redirect('/student'));
});

app.post('/student/change-password', (req, res) => {
    if (req.session.role !== 'student') return res.status(403).json({ success: false });
    const { current_password, new_password } = req.body;
    
    db.get("SELECT * FROM users WHERE id = ? AND password = ?", [req.session.userId, current_password], (err, user) => {
        if (!user) return res.json({ success: false, message: "Incorrect current password!" });
        db.run("UPDATE users SET password = ? WHERE id = ?", [new_password, req.session.userId], () => {
            res.json({ success: true, message: "Password updated successfully!" });
        });
    });
});

// --- ADMIN ROUTES ---
app.get('/admin', (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    
    db.all(`SELECT requests.*, users.student_number, users.name FROM requests JOIN users ON requests.user_id = users.id ORDER BY CASE WHEN requests.status = 'Pending' THEN 1 ELSE 2 END, requests.id DESC`, [], (err, requests) => {
        db.all(`SELECT appointments.*, users.student_number, users.name FROM appointments JOIN users ON appointments.user_id = users.id ORDER BY appointments.id DESC`, [], (err, queue) => {
            db.all("SELECT * FROM audit_logs ORDER BY timestamp DESC LIMIT 10", [], (err, logs) => {
                const stats = {
                    total: requests.length,
                    pending: requests.filter(r => r.status === 'Pending').length,
                    approved: requests.filter(r => r.status === 'Approved').length,
                    ready: requests.filter(r => r.status === 'Ready to Claim').length,
                    rejected: requests.filter(r => r.status === 'Rejected').length
                };
                res.render('admin', { requests, stats, queue, logs: logs || [] });
            });
        });
    });
});

app.get('/admin/export', (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    db.all(`SELECT requests.*, users.student_number FROM requests JOIN users ON requests.user_id = users.id`, [], (err, rows) => {
        let csv = "Request ID,Student ID,Document Type,Status,Remarks,Date Requested\n";
        rows.forEach(row => {
            let safeRemarks = row.remarks ? row.remarks.replace(/,/g, ' ') : '';
            csv += `${row.id},${row.student_number},${row.type},${row.status},"${safeRemarks}",${row.date_requested || 'N/A'}\n`;
        });
        logActivity(req.session.username, 'Exported monthly report');
        res.header('Content-Type', 'text/csv');
        res.attachment('SSO_Monthly_Report.csv');
        return res.send(csv);
    });
});

app.post('/admin/import-csv', upload.single('csv_file'), (req, res) => {
    if (req.session.role !== 'admin') return res.redirect('/');
    if (!req.file) return res.redirect('/admin');
    const results = [];
    fs.createReadStream(req.file.path).pipe(csv()).on('data', (data) => results.push(data)).on('end', () => {
        const stmt = db.prepare("INSERT OR IGNORE INTO mock_sis (student_number, name, email) VALUES (?, ?, ?)");
        results.forEach(row => { 
            if (row.student_number && row.name && row.email) stmt.run(row.student_number, row.name, row.email); 
        });
        stmt.finalize();
        fs.unlinkSync(req.file.path);
        logActivity(req.session.username, 'Imported new Master List CSV');
        res.redirect('/admin');
    });
});

app.post('/admin/approve/:id', async (req, res) => {
    if (req.session.role !== 'admin') return res.status(403).json({ success: false });
    const qrString = `PUP-SP-VERIFIED-REQ-${req.params.id}-${Date.now()}`; 
    const qrImage = await QRCode.toDataURL(qrString); 
    const remarks = req.body.remarks || 'All requirements met.';

    db.get("SELECT users.email, users.name, requests.type FROM requests JOIN users ON requests.user_id = users.id WHERE requests.id = ?", [req.params.id], (err, userReq) => {
        db.run("UPDATE requests SET status = 'Approved', qr_image = ?, qr_text = ?, remarks = ? WHERE id = ?", [qrImage, qrString, remarks, req.params.id], () => {
            logActivity(req.session.username, `Approved request #${req.params.id}`);
            if (userReq && userReq.email) {
                transporter.sendMail({
                    from: 'PUP San Pedro SSO <no-reply@pup.edu.ph>',
                    to: userReq.email,
                    subject: 'Document Request Approved',
                    text: `Good day, ${userReq.name}! Your request for ${userReq.type} has been APPROVED.\n\nRemarks: ${remarks}`
                });
            }
            res.json({ success: true, message: 'Request approved successfully!' });
        });
    });
});

app.post('/admin/reject/:id', (req, res) => {
    if (req.session.role !== 'admin') return res.status(403).json({ success: false });
    const remarks = req.body.remarks || 'Incomplete requirements.';

    db.get("SELECT users.email, users.name, requests.type FROM requests JOIN users ON requests.user_id = users.id WHERE requests.id = ?", [req.params.id], (err, userReq) => {
        db.run("UPDATE requests SET status = 'Rejected', remarks = ? WHERE id = ?", [remarks, req.params.id], () => {
            logActivity(req.session.username, `Rejected request #${req.params.id}`);
            if (userReq && userReq.email) {
                transporter.sendMail({
                    from: 'PUP San Pedro SSO <no-reply@pup.edu.ph>',
                    to: userReq.email,
                    subject: 'Document Request Rejected',
                    text: `Good day, ${userReq.name}. Unfortunately, your request for ${userReq.type} was REJECTED.\n\nReason: ${remarks}`
                });
            }
            res.json({ success: true, message: 'Request rejected!' });
        });
    });
});

app.post('/admin/claim/:id', (req, res) => {
    if (req.session.role !== 'admin') return res.status(403).json({ success: false });
    db.get("SELECT users.email, users.name, requests.type FROM requests JOIN users ON requests.user_id = users.id WHERE requests.id = ?", [req.params.id], (err, userReq) => {
        db.run("UPDATE requests SET status = 'Ready to Claim' WHERE id = ?", [req.params.id], () => {
            logActivity(req.session.username, `Marked request #${req.params.id} as Ready to Claim`);
            if (userReq && userReq.email) {
                transporter.sendMail({
                    from: 'PUP San Pedro SSO <no-reply@pup.edu.ph>',
                    to: userReq.email,
                    subject: 'Document Ready to Claim',
                    text: `Hello ${userReq.name}, your ${userReq.type} is now READY TO CLAIM.`
                });
            }
            res.json({ success: true, message: 'Document marked ready!' });
        });
    });
});

app.post('/admin/serve-queue/:id', (req, res) => {
    if (req.session.role !== 'admin') return res.status(403).json({ success: false });
    db.run("UPDATE appointments SET status = 'Completed' WHERE id = ?", [req.params.id], () => {
        logActivity(req.session.username, `Served queue ticket ID #${req.params.id}`);
        res.json({ success: true, message: 'Queue served!' });
    });
});

app.get('/admin/scanner', (req, res) => { if (req.session.role !== 'admin') return res.redirect('/'); res.render('scanner'); });
app.post('/api/verify', (req, res) => {
    const { qr_text } = req.body;
    db.get(`SELECT requests.*, users.student_number, users.name FROM requests JOIN users ON requests.user_id = users.id WHERE qr_text = ?`, [qr_text], (err, request) => {
        if (request) { res.json({ success: true, request }); } 
        else { res.json({ success: false, message: "WARNING: Document Not Found or Forged!" }); }
    });
});
app.get('/logout', (req, res) => { 
    if (req.session.role === 'admin') logActivity(req.session.username, 'Admin logged out');
    req.session.destroy(); 
    res.redirect('/'); 
});

app.listen(3000, () => console.log('SSO System complete and running on http://localhost:3000'));