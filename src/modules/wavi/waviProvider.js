import {markWaviUnavailable} from './waviAvailability.js';
// Provider boundary: core passes messages/tool definitions and receives calls,
// structured data, usage and opaque continuation state. No provider SDK in core.
export function getProvider(env=process.env){
 const name=env.WAVI_PROVIDER||'openai';
 if(name!=='openai')throw Object.assign(new Error('The selected WAVI provider is not configured'),{statusCode:503});
 if(!env.OPENAI_API_KEY)throw Object.assign(new Error('WAVI is not configured yet'),{statusCode:503});
 return {name,async respond({messages,instructions,tools,schema,model,state,results,signal}){
  const input=state?[...state,...results.map(r=>({type:'function_call_output',call_id:r.id,output:JSON.stringify(r.value)}))]:messages;
  if(JSON.stringify(input).length>40000)throw new Error('WAVI context limit reached');
  const response=await fetch('https://api.openai.com/v1/responses',{
   method:'POST',headers:{Authorization:`Bearer ${env.OPENAI_API_KEY}`,'Content-Type':'application/json'},signal,
   body:JSON.stringify({model,instructions,input,store:false,include:['reasoning.encrypted_content'],max_output_tokens:1800,
    reasoning:{effort:'low'},parallel_tool_calls:false,
    tools:tools.map(t=>({type:'function',name:t.name,description:t.description,parameters:t.parameters,strict:true})),
    text:{format:{type:'json_schema',name:'wavi_answer',strict:true,schema}}})
  });
  if(!response.ok){markWaviUnavailable(env);await response.body?.cancel();throw Object.assign(new Error('WAVI provider is temporarily unavailable'),{code:`provider_${response.status}`});}
  const data=await response.json();
  const usage={input:Number(data.usage?.input_tokens)||0,output:Number(data.usage?.output_tokens)||0};
  if(data.status!=='completed')throw Object.assign(new Error('WAVI could not complete this response'),{code:'incomplete',usage});
  const output=Array.isArray(data.output)?data.output:[];
  if(output.some(x=>x.content?.some(c=>c.type==='refusal')))return{calls:[],data:{intent:'unsupported',eventIds:[],clarification:'none'},usage,state:null};
  const calls=output.filter(x=>x.type==='function_call').map(x=>({id:x.call_id,name:x.name,arguments:x.arguments}));
  let parsed=null;
  if(!calls.length){
   try{parsed=JSON.parse(output.flatMap(x=>x.content||[]).filter(x=>x.type==='output_text').map(x=>x.text).join(''));}
   catch{throw Object.assign(new Error('WAVI returned an invalid response'),{code:'invalid_output',usage});}
  }
  return{calls,data:parsed,usage,state:[...input,...output]};
 }};
}
