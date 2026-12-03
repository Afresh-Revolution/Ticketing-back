import { Router } from 'express';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import {query,transaction,createId} from '../../shared/config/db.js';
import {config} from '../../shared/config/env.js';
import {requireAuth,requireSuperAdmin} from '../../middleware/auth.js';
import {assertManager,isSuper,audit} from './access.js';
import {searchEvents} from './discover.js';
import {minorUnits} from '../orders/paymentRules.js';
import {campaignEfficiency} from './growthMetrics.js';
const router=Router();
const wrap=fn=>async(req,res)=>{try{await fn(req,res);}catch(e){res.status(e.statusCode||400).json({error:e.message});}};
const text=(v,max=200)=>typeof v==='string'?v.trim().slice(0,max):'';
router.get('/campaigns',requireAuth,wrap(async(req,res)=>{
 const rows=await query(`SELECT c.*,e.title,
  (SELECT count(*)::int FROM campaign_metric_events m WHERE m.campaign_id=c.id AND kind='impression') impressions,
  (SELECT count(*)::int FROM campaign_metric_events m WHERE m.campaign_id=c.id AND kind='visit') visits,
  (SELECT count(*)::int FROM campaign_metric_events m WHERE m.campaign_id=c.id AND kind='checkout_start') checkout_starts,
  (SELECT count(*)::int FROM campaign_order_attribution a JOIN "Order" o ON o.id=a.order_id WHERE a.campaign_id=c.id AND o.status='paid') paid_orders,
  (SELECT COALESCE(SUM(o."totalAmount"),0) FROM campaign_order_attribution a JOIN "Order" o ON o.id=a.order_id WHERE a.campaign_id=c.id AND o.status='paid') attributed_sales
  FROM managed_campaigns c JOIN "Event" e ON e.id=c.event_id WHERE ($1::boolean OR c.owner_id=$2) ORDER BY c.created_at DESC LIMIT 100`,[isSuper(req),String(req.userId)]);
 res.json(rows.rows.map(row=>({...row,...campaignEfficiency(row)})));
}));
router.post('/campaigns',requireAuth,wrap(async(req,res)=>{
 const b=req.body||{};await assertManager(req,b.eventId);
 const starts=new Date(b.startsAt),ends=new Date(b.endsAt),budget=minorUnits(b.budget);
 if(!Number.isFinite(starts.getTime())||!Number.isFinite(ends.getTime())||starts>=ends||ends<=new Date()||budget<=0)throw new Error('Choose a future schedule and positive budget');
 if(!['web_discovery','mobile_discovery'].includes(b.placement))throw new Error('Choose a supported placement');
 if(!text(b.objective)||!text(b.city)||!text(b.category))throw new Error('Objective, city and category are required');
 const creative=text(b.creativeUrl,2000);if(creative&&new URL(creative).protocol!=='https:')throw new Error('Creative asset URL must use HTTPS');
 const id=createId();await query(`INSERT INTO managed_campaigns(id,event_id,owner_id,objective,city,category,creative_url,placement,starts_at,ends_at,budget_minor,status)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[id,String(b.eventId),String(req.userId),text(b.objective),text(b.city),text(b.category),creative||null,b.placement,starts,ends,budget,b.submit?'submitted':'draft']);
 await audit(req.userId,'campaign_enquiry_created','managed_campaign',id,{});res.status(201).json({id});
}));
router.patch('/campaigns/:id',requireAuth,wrap(async(req,res)=>{
 await transaction(async()=>{
  await query("SELECT pg_advisory_xact_lock(hashtextextended('managed-campaign-schedule',0))");
  const c=(await query('SELECT * FROM managed_campaigns WHERE id=$1 FOR UPDATE',[req.params.id])).rows[0];
  if(!c)throw new Error('Campaign not found');if(!isSuper(req)&&c.owner_id!==String(req.userId))throw Object.assign(new Error('Forbidden'),{statusCode:403});
  const status=req.body?.status;const transitions={draft:['submitted','cancelled'],submitted:['approved','rejected','cancelled'],approved:['active','cancelled'],active:['paused','completed'],paused:['active','completed','cancelled'],rejected:['submitted'],completed:[],cancelled:[]};
  if(!transitions[c.status]?.includes(status))throw new Error('Invalid campaign transition');
  if(['approved','rejected','active','completed'].includes(status)&&!isSuper(req))throw Object.assign(new Error('Administrator review required'),{statusCode:403});
  let booked=Number(c.booked_minor),reconciled=Number(c.reconciled_minor);
  if(req.body.bookedAmount!=null||req.body.reconciledAmount!=null){if(!isSuper(req))throw Object.assign(new Error('Administrator cost reconciliation required'),{statusCode:403});booked=req.body.bookedAmount!=null?minorUnits(req.body.bookedAmount):booked;reconciled=req.body.reconciledAmount!=null?minorUnits(req.body.reconciledAmount):reconciled;}
  if(booked>Number(c.budget_minor)||reconciled>Number(c.budget_minor))throw new Error('Campaign budget cap exceeded');
  if(status==='active'){
   if(new Date(c.starts_at)>new Date()||new Date(c.ends_at)<=new Date())throw new Error('Campaign is outside its scheduled window');
   const count=Number((await query(`SELECT count(*)::int n FROM managed_campaigns WHERE id<>$1 AND placement=$2 AND lower(city)=lower($3) AND status='active' AND starts_at<$5 AND ends_at>$4`,[c.id,c.placement,c.city,c.starts_at,c.ends_at])).rows[0].n);
   if(count>=3)throw new Error('All three placements are booked for this city and schedule');
  }
  const reason=text(req.body.reason,2000);if(!reason)throw new Error('A reason is required for campaign changes');
  await query('UPDATE managed_campaigns SET status=$2,review_reason=$3,reviewed_by=$4,booked_minor=$5,reconciled_minor=$6 WHERE id=$1',[c.id,status,reason,String(req.userId),booked,reconciled]);
  await audit(req.userId,'managed_campaign_updated','managed_campaign',c.id,{from:c.status,to:status,bookedMinor:booked,reconciledMinor:reconciled});
 });res.json({ok:true});
}));
router.get('/placements',wrap(async(req,res)=>{
 const placement=req.query.surface==='mobile'?'mobile_discovery':'web_discovery';
 const campaigns=(await query(`SELECT * FROM managed_campaigns WHERE placement=$1 AND status='active' AND starts_at<=now() AND ends_at>now() AND reconciled_minor<budget_minor ORDER BY starts_at,id LIMIT 100`,[placement])).rows;
 if(!campaigns.length)return res.json([]);
 const matches=await searchEvents({...req.query,ids:campaigns.map(c=>c.event_id).join(','),page:1,pageSize:100});
 res.json(campaigns.flatMap(c=>{const event=matches.events.find(e=>e.id===c.event_id);if(!event||String(event.category).toLowerCase()!==c.category.toLowerCase()||![event.city,event.citySlug,event.location,event.venue].some(v=>String(v||'').toLowerCase().includes(c.city.toLowerCase())))return[];
  return[{id:c.id,event,label:'Sponsored',attributionToken:jwt.sign({campaignId:c.id,eventId:c.event_id,source:'sponsored',policy:'last-eligible-nondirect-v1',acquiredAt:new Date().toISOString()},config.jwtSecret,{expiresIn:'7d',audience:'gatewav-attribution'})}];}).slice(0,3));
}));
router.post('/campaigns/:id/metrics',wrap(async(req,res)=>{
 const {kind,sessionId}=req.body||{};if(!['impression','visit'].includes(kind)||typeof sessionId!=='string'||sessionId.length<10||sessionId.length>100)throw new Error('Invalid metric');
 const hash=crypto.createHmac('sha256',config.jwtSecret).update(`${req.params.id}:${new Date().toISOString().slice(0,10)}:${sessionId}`).digest('hex');
 await query(`INSERT INTO campaign_metric_events(id,campaign_id,kind,session_hash) SELECT $1,id,$3,$4 FROM managed_campaigns WHERE id=$2 AND status='active' AND starts_at<=now() AND ends_at>now() ON CONFLICT DO NOTHING`,[createId(),req.params.id,kind,hash]);res.json({ok:true});
}));
router.get('/prospects',requireAuth,requireSuperAdmin,wrap(async(_req,res)=>{res.json((await query('SELECT * FROM growth_prospects ORDER BY next_followup ASC NULLS LAST,created_at DESC LIMIT 200')).rows);}));
router.post('/prospects',requireAuth,requireSuperAdmin,wrap(async(req,res)=>{
 const b=req.body||{};if(!text(b.name)||!text(b.source)||!['organizer','venue','campus','ambassador','vendor'].includes(b.partnerType))throw new Error('Name, source and partner type are required');
 if(b.nextFollowup&&!Number.isFinite(Date.parse(b.nextFollowup)))throw new Error('Invalid follow-up date');
 const id=createId();await query(`INSERT INTO growth_prospects(id,name,partner_type,source,owner_id,next_followup,notes,contact_email,communication_consent,linked_organizer_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,[id,text(b.name),b.partnerType,text(b.source),String(req.userId),b.nextFollowup||null,text(b.notes,5000),text(b.email)||null,b.communicationConsent===true,text(b.linkedOrganizerId)||null]);await audit(req.userId,'prospect_created','prospect',id,{});res.status(201).json({id});
}));
router.patch('/prospects/:id',requireAuth,requireSuperAdmin,wrap(async(req,res)=>{
 const b=req.body||{};if(!['new','contacted','onboarding','first_event','first_sale','repeat_host','closed'].includes(b.stage))throw new Error('Invalid prospect stage');
 if(b.nextFollowup&&!Number.isFinite(Date.parse(b.nextFollowup)))throw new Error('Invalid follow-up date');
 const result=await query('UPDATE growth_prospects SET stage=$2,notes=$3,next_followup=$4,updated_at=now() WHERE id=$1 RETURNING id',[req.params.id,b.stage,text(b.notes,5000),b.nextFollowup||null]);if(!result.rows.length)return res.status(404).json({error:'Prospect not found'});await audit(req.userId,'prospect_updated','prospect',req.params.id,{stage:b.stage});res.json({ok:true});
}));
export default router;
