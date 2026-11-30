import { Router } from 'express';
import { requireAuth, requireSuperAdmin } from '../../middleware/auth.js';
import { query } from '../../shared/config/db.js';
import { audit } from './access.js';
const router=Router();router.use(requireAuth,requireSuperAdmin);
const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch{res.status(500).json({error:'WhatsApp operations request failed'});}};
router.get('/health',wrap(async(_req,res)=>{
 const [inbox,outbox]=await Promise.all([query('SELECT state,count(*)::int count FROM whatsapp_inbox GROUP BY state'),query('SELECT status,count(*)::int count FROM whatsapp_outbox GROUP BY status')]);
 const failures=await query("SELECT id,status,attempts,last_error,created_at FROM whatsapp_outbox WHERE status IN ('failed','window_expired') ORDER BY created_at DESC LIMIT 50");
 res.json({enabled:process.env.WHATSAPP_ENABLED==='true',configured:['WHATSAPP_PHONE_NUMBER_ID','WHATSAPP_PUBLIC_NUMBER','WHATSAPP_ACCESS_TOKEN','WHATSAPP_APP_SECRET','WHATSAPP_VERIFY_TOKEN','WHATSAPP_GRAPH_VERSION'].every(k=>Boolean(process.env[k])),inbox:inbox.rows,outbox:outbox.rows,failures:failures.rows});
}));
router.get('/handoffs',wrap(async(_req,res)=>{
 res.json((await query('SELECT contact_id,recipient,last_message_at,assigned_to FROM whatsapp_sessions WHERE handoff=true ORDER BY last_message_at LIMIT 100')).rows);
}));
router.post('/handoffs/:contactId',wrap(async(req,res)=>{
 const action=req.body?.action;
 if(!['assign','resolve'].includes(action))return res.status(400).json({error:'Choose assign or resolve'});
 const result=await query(`UPDATE whatsapp_sessions SET assigned_to=$2,handoff=$3,resolved_at=CASE WHEN $3 THEN NULL ELSE now() END WHERE contact_id=$1 RETURNING contact_id`,[req.params.contactId,String(req.userId),action==='assign']);
 if(!result.rows.length)return res.status(404).json({error:'Handoff not found'});
 await audit(req.userId,`whatsapp_handoff_${action}`,'whatsapp_session',req.params.contactId,{});
 res.json({ok:true});
}));
export default router;
