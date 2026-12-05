import {getInstagramCover,saveInstagramPng,readInstagramPng,removeUncommittedInstagramPng} from "./cafe-instagram-media";
import {invalidatePublic} from "./cafe-public-cache";
import {youtubeId,approvedVideoUrl} from "./cafe-video";
import {moderateComment} from "./cafe-moderation";
import {uploadCover,listCovers,deleteReaderAvatar,validMediaKey,canDeleteMedia,mediaPublicUrl,getLibraryImage,removeLibraryImage} from "./cafe-media";
import {GUIDE_MARKER,packGuide} from "./cafe-guide";
import {isContentType} from "./cafe-content-type";
import {safeReturnPath,newPkce,EMAIL_CODE_LOGIN_ENABLED} from "./cafe-oauth";
import {normalizeUsername,usernameSyntax} from "./cafe-username";
import {illustratedEditionItem,type EditionItem} from "./cafe-edition-images";
// Server only: no credentials in VITE_* or client modules.
type Env=Record<string,string|undefined>;
type User={id:string;email:string;email_confirmed_at?:string};
type AuthToken={access_token:string;refresh_token:string;expires_in:number;user:User};
type PostInput={content_type:import("./cafe-content-type").ContentType;slug:string;title:string;summary:string;paragraphs:string[];topic:string;author:"manual"|"automatic";source_url:string;source_name:string;image_url:string|null;image_alt:string|null;youtube_id:string|null;video_url:string|null;source_event_key?:string;status:"published"};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const emailRegex=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const topics=new Set(["chatgpt","claude","lovable","codex","gemini","desenvolvimento","automacao","ferramentas"]);
class ApiError extends Error{constructor(public status:number,message:string){super(message);}}
const bad=(message:string)=>{throw new ApiError(400,message);};
function str(v:unknown,max:number){if(typeof v!=="string"||!v.trim()||v.length>max)throw new ApiError(400,"Preencha os campos corretamente.");return v.trim();}
function mail(v:unknown){const s=str(v,254).toLowerCase();if(!emailRegex.test(s))bad("E-mail inválido.");return s;}
function id(v:unknown){const s=str(v,36);if(!uuid.test(s))bad("Identificador inválido.");return s;}
function url(v:unknown){const s=str(v,2048);try{const u=new URL(s);if(u.protocol!=="https:"||u.username||u.password)throw Error();return u.href;}catch{throw new ApiError(400,"Use uma URL HTTPS válida.");}}
function cookie(req:Request,name:string){return req.headers.get("cookie")?.split(";").map(x=>x.trim()).find(x=>x.startsWith(name+"="))?.slice(name.length+1)??"";}
function setCookie(name:string,value:string,maxAge:number,secure:boolean){return name+"="+value+"; Path=/; HttpOnly; SameSite=Lax; Max-Age="+maxAge+(secure?"; Secure":"");}
function responseJson(data:unknown,status=200,cookies:string[]=[]){const h=new Headers({"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});cookies.forEach(c=>h.append("Set-Cookie",c));return new Response(JSON.stringify(data),{status,headers:h});}
function parsePost(body:Record<string,unknown>,author:"manual"|"automatic",mediaOrigin?:string):PostInput{
 const contentType=body.content_type;if(!isContentType(contentType))throw new ApiError(400,"Escolha o tipo de publicação: Dica ou Atualização.");
 const slug=str(body.slug,180);if(!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug))bad("Slug inválido.");const topic=str(body.topic,40);if(!topics.has(topic))bad("Categoria inválida.");
 const guide=body.format==="guide";if(guide&&(author!=="manual"||contentType!=="tip"||typeof body.body!=="string"))bad("Guias são publicações manuais da categoria Dicas.");
 let paragraphs:string[]=[];
 if(guide){try{paragraphs=packGuide(body.body as string);}catch(e){bad(e instanceof Error?e.message:"Guia inválido.");}}else paragraphs=typeof body.body==="string"?body.body.trim().split(/\n\s*\n/).map(p=>p.trim()).filter(Boolean):Array.isArray(body.paragraphs)?body.paragraphs.map(p=>str(p,1500)):[];
 if(!guide&&(paragraphs.includes(GUIDE_MARKER)||paragraphs.length<1||paragraphs.length>3||paragraphs.join(" ").length>3500))bad("Use de um a três parágrafos curtos.");
 if(body.format==="quick"&&paragraphs.length!==1)bad("Publicação rápida deve ter um parágrafo.");
 if(body.format==="full"&&paragraphs.length<2)bad("Publicação completa deve ter dois ou três parágrafos.");
 const youtube=youtubeId(body.youtube_url),video=approvedVideoUrl(body.video_url,mediaOrigin);
 if(body.youtube_url&&!youtube)bad("Informe um link válido do YouTube.");
 if(body.video_url&&!video)bad("Use um MP4 autorizado no domínio de mídia.");
 if(youtube&&video)bad("Escolha apenas um vídeo.");
 return {youtube_id:youtube,video_url:video,content_type:contentType,slug,title:str(body.title,180),summary:str(body.summary,600),paragraphs,topic,author,source_url:url(body.source_url),source_name:str(body.source_name,160),image_url:body.image_url?url(body.image_url):null,image_alt:body.image_url?str(body.image_alt,300):null,status:"published",...(author==="automatic"?{source_event_key:str(body.source_event_key,500)}:{})};
}
export async function cafeApi(request:Request,runtime:unknown):Promise<Response>{
 const env:Env={...(typeof process!=="undefined"?process.env:{}),...(runtime&&typeof runtime==="object"?runtime as Env:{})};
 const secure=new URL(request.url).protocol==="https:";
 const action=new URL(request.url).pathname.replace(/^\/api\/cafe\//,"");
 const cookies:string[]=[];
 function json(data:unknown,status=200,extra:string[]=[]){const merged=new Map<string,string>();for(const value of [...cookies,...extra])merged.set(value.split("=")[0],value);return responseJson(data,status,[...merged.values()]);}
 function sessionCookies(token:AuthToken){return [setCookie("cafe_session",token.access_token,Math.max(1,Math.min(token.expires_in,3600)),secure),setCookie("cafe_refresh",token.refresh_token,400*86400,secure)];}
 function clearSessionCookies(){return [setCookie("cafe_session","",0,secure),setCookie("cafe_refresh","",0,secure)];}
 const callback=action==="google-callback";
 const coverAutomation=action==="automation-cover-claim"||action==="automation-cover-attach"||action==="automation-youtube-edition"||action==="automation-youtube-claim"||action==="automation-youtube-record";
 const upload=action==="admin-instagram-save"||action==="admin-upload-image"||action==="automation-upload-image"||action==="profile-avatar";
 function oauthRedirect(outcome:"google"|"error",extra:string[]=[]){let next="/";try{next=safeReturnPath(decodeURIComponent(cookie(request,"cafe_oauth_next")));}catch{}const target=new URL(next,new URL(request.url).origin);target.searchParams.set("cafe_auth",outcome);const h=new Headers({Location:target.href,"Cache-Control":"no-store","Referrer-Policy":"no-referrer"});[setCookie("cafe_oauth_verifier","",0,secure),setCookie("cafe_oauth_next","",0,secure),...extra].forEach(c=>h.append("Set-Cookie",c));return new Response(null,{status:303,headers:h});}
 try{
  if(callback?request.method!=="GET":request.method!=="POST")return json({error:"Método inválido."},405);
  if(!callback&&!coverAutomation&&action!=="automation-post"&&action!=="automation-edition"&&action!=="automation-upload-image"&&request.headers.get("origin")!==new URL(request.url).origin)throw new ApiError(403,"Origem inválida.");
  if(action==="privacy-clear")return json({ok:true},200,[setCookie("cafe_visitor","",0,secure)]);
  if(!env.SUPABASE_URL||!env.SUPABASE_ANON_KEY||!env.SUPABASE_SERVICE_ROLE_KEY)throw new ApiError(503,"Serviço ainda não configurado.");
  if(!callback&&!upload&&!request.headers.get("content-type")?.startsWith("application/json"))throw new ApiError(415,"Formato inválido.");
  const raw=callback||upload?"{}":await request.text();if(raw.length>(action==="admin-post"?120000:action==="admin-avatar"?40000:20000))throw new ApiError(413,"Solicitação muito grande.");
  let body:Record<string,unknown>;try{body=JSON.parse(raw);if(!body||typeof body!=="object"||Array.isArray(body))bad("Dados inválidos.");}catch{throw new ApiError(400,"Dados inválidos.");}
  const base=env.SUPABASE_URL.replace(/\/$/,"");
  async function call<T>(path:string,method="GET",data?:unknown,options:{key?:string;token?:string;prefer?:string}={}):Promise<T>{
   const key=options.key??env.SUPABASE_SERVICE_ROLE_KEY!;
   const resp=await fetch(base+path,{method,headers:{apikey:key,Authorization:"Bearer "+(options.token??key),"Content-Type":"application/json",...(options.prefer?{Prefer:options.prefer}:{})},...(data!==undefined?{body:JSON.stringify(data)}:{})});
   if(!resp.ok){if(resp.status===401||resp.status===403)throw new ApiError(401,"Acesso não autorizado.");if(resp.status===429){if(path.startsWith("/rest/v1/cafe_reader_profiles")){const detail=await resp.json().catch(()=>null) as {code?:string;message?:string}|null;if(detail?.code==="PT429"&&detail.message==="Username cooldown")throw new ApiError(429,"Você já fez 3 alterações de @. Aguarde a carência de 7 dias.");}if(path==="/auth/v1/otp"){const detail=await resp.json().catch(()=>null) as {code?:string;error_code?:string}|null;const code=detail?.error_code??detail?.code;if(code==="over_email_send_rate_limit")throw new ApiError(429,"Aguarde pelo menos 60 segundos desde o último pedido de código e tente novamente. Se persistir, tente mais tarde.");}throw new ApiError(429,"Limite temporário de solicitações atingido. Aguarde antes de tentar novamente.");}if(resp.status===409)throw new ApiError(409,"Registro já existente.");if(path.startsWith("/rest/v1/cafe_reader_profiles")&&resp.status===400){const detail=await resp.json().catch(()=>null) as {code?:string;message?:string}|null;if(detail?.code==="23514"&&detail.message==="Username reserved")throw new ApiError(409,"Este @ está reservado e não está disponível.");throw new ApiError(400,"Nome de usuário inválido.");}if(path==="/rest/v1/rpc/cafe_react"&&resp.status===400){const detail=await resp.json().catch(()=>null) as {code?:string;message?:string}|null;if(detail?.code==="P0001"&&detail.message==="Post unavailable")throw new ApiError(410,"Esta matéria não está mais disponível. Atualize o feed.");}throw new ApiError(502,"O serviço não conseguiu concluir a operação.");}
   const text=await resp.text();return text?JSON.parse(text) as T:undefined as T;
  }
  const rest=<T>(table:string,method="GET",data?:unknown,prefer?:string)=>call<T>("/rest/v1/"+table,method,data,{prefer});
  const auth=<T>(path:string,method="GET",data?:unknown,token?:string)=>call<T>("/auth/v1/"+path,method,data,{key:env.SUPABASE_ANON_KEY,token});
  const isAdmin=(u:User)=>Boolean(u.email_confirmed_at&&["lovacademyoficial@gmail.com",...(env.CAFE_ADMIN_EMAILS??"").split(",").map(e=>e.trim().toLowerCase())].includes(u.email.toLowerCase()));
  async function availableUsername(value:unknown){const name=usernameSyntax(value);if(!name)throw new ApiError(400,"Escolha um @ válido, com 3 a 24 caracteres.");if(!normalizeUsername(name))throw new ApiError(409,"Este @ está reservado e não está disponível.");const rows=await rest<{name:string}[]>("cafe_reserved_usernames?select=name&name=eq."+encodeURIComponent(name.replaceAll("_",""))+"&limit=1");if(rows.length)throw new ApiError(409,"Este @ está reservado e não está disponível.");return name;}
  async function profile(u:User){const rows=await rest<{username:string}[]>("cafe_reader_profiles?select=username&user_id=eq."+u.id+"&limit=1");return rows[0]?.username??null;}
  const session=async(u:User)=>{const [username,rows]=await Promise.all([profile(u),rest<{active:boolean;welcome_status:string;source:string}[]>("cafe_newsletter_subscriptions?select=active,welcome_status,source&email=eq."+encodeURIComponent(u.email.toLowerCase())+"&limit=1")]);const sub=rows[0];if(username&&u.email_confirmed_at&&sub?.active&&sub.source==="extension"&&sub.welcome_status==="deferred"){await rest("rpc/cafe_queue_imported_account_welcome","POST",{p_user_id:u.id,p_email:u.email,p_verified_at:u.email_confirmed_at});}const reader=await readerState(u.id);return {email:u.email,admin:isAdmin(u),username,newsletter_active:sub?.active===true,avatar_url:reader?.avatar_url??null,moderation_status:reader?.moderation_status??"active",restricted_until:reader?.restricted_until??null,moderation_reason:reader?.moderation_reason??null,username_changes_remaining:reader?.username_locked_until&&Date.parse(reader.username_locked_until)<=Date.now()?3:Math.max(0,3-(reader?.username_change_count??0)),username_locked_until:reader?.username_locked_until??null};};
  async function readerState(userId:string){const rows=await rest<{avatar_url:string|null;moderation_status:string;restricted_until:string|null;moderation_reason:string|null;username_change_count:number;username_locked_until:string|null}[]>("cafe_reader_profiles?select=avatar_url,moderation_status,restricted_until,moderation_reason,username_change_count,username_locked_until&user_id=eq."+userId+"&limit=1");return rows[0];}
   let currentAccess=cookie(request,"cafe_session");
  let resolvedUser:Promise<User|null>|undefined;
  async function resolveUser():Promise<User|null>{
   if(currentAccess){try{const u=await auth<User>("user","GET",undefined,currentAccess);if(u.email_confirmed_at)return u;}catch(e){if(!(e instanceof ApiError)||e.status!==401)throw e;}}
   const refresh=cookie(request,"cafe_refresh");if(!refresh)return null;
   const response=await fetch(base+"/auth/v1/token?grant_type=refresh_token",{method:"POST",headers:{apikey:env.SUPABASE_ANON_KEY!,Authorization:"Bearer "+env.SUPABASE_ANON_KEY,"Content-Type":"application/json"},body:JSON.stringify({refresh_token:refresh})});
   if(!response.ok){const detail=await response.json().catch(()=>null) as {error_code?:string;code?:string}|null;const code=detail?.error_code??detail?.code;if(response.status===400&&["refresh_token_not_found","refresh_token_already_used","session_not_found","session_expired","user_not_found"].includes(code??"")){cookies.push(...clearSessionCookies());return null;}throw new ApiError(503,"Não foi possível renovar a sessão. Tente novamente.");}
   const token=await response.json() as AuthToken;if(!token.access_token||!token.refresh_token||!token.user?.email_confirmed_at)throw new ApiError(503,"Não foi possível renovar a sessão.");
   currentAccess=token.access_token;cookies.push(...sessionCookies(token));return token.user;
  }
  async function user(required=true):Promise<User|null>{const u=await (resolvedUser??=resolveUser());if(!u&&required)throw new ApiError(401,"Entre com seu e-mail.");return u;}
  async function admin(){const u=await user();if(!u||!isAdmin(u))throw new ApiError(403,"Acesso restrito à equipe editorial.");if(!await profile(u))throw new ApiError(403,"Conclua seu cadastro com um nome de usuário.");return u;}
  async function limit(scope:string,bucket:string,max:number){const hash=Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(bucket+"|"+(env.CAFE_RATE_SECRET??env.SUPABASE_SERVICE_ROLE_KEY))))).map(x=>x.toString(16).padStart(2,"0")).join("");if(!await rest<boolean>("rpc/cafe_limit","POST",{p_scope:scope,p_bucket:hash,p_max:max}))throw new ApiError(429,"Limite de solicitações nesta hora atingido. Tente novamente na próxima hora.");}
  async function ensureWritable(u:User){const p=await readerState(u.id);if(p?.moderation_status==="banned"||p?.moderation_status==="restricted"&&(!p.restricted_until||Date.parse(p.restricted_until)>Date.now()))throw new ApiError(403,"Sua conta está restrita. Consulte seu perfil.");}
  const ip=request.headers.get("cf-connecting-ip")??"unknown";
  if(action==="google-start"){
   if(env.CAFE_GOOGLE_AUTH_ENABLED!=="true")throw new ApiError(503,"O login com Google ainda está sendo configurado.");
   await limit("google-start",ip,20);const {verifier,challenge}=await newPkce();const authorize=new URL(base+"/auth/v1/authorize");authorize.searchParams.set("provider","google");authorize.searchParams.set("scopes","openid email");authorize.searchParams.set("redirect_to",new URL("/api/cafe/google-callback",request.url).href);authorize.searchParams.set("code_challenge",challenge);authorize.searchParams.set("code_challenge_method","s256");
   return json({url:authorize.href},200,[setCookie("cafe_oauth_verifier",verifier,600,secure),setCookie("cafe_oauth_next",encodeURIComponent(safeReturnPath(body.next)),600,secure)]);
  }
  if(callback){
   if(env.CAFE_GOOGLE_AUTH_ENABLED!=="true")return oauthRedirect("error");
   const code=new URL(request.url).searchParams.get("code"),verifier=cookie(request,"cafe_oauth_verifier");if(!code||code.length>2048||!/^[-_a-zA-Z0-9]{43}$/.test(verifier))return oauthRedirect("error");
   const token=await auth<AuthToken>("token?grant_type=pkce","POST",{auth_code:code,code_verifier:verifier});
   const verified=await auth<User>("user","GET",undefined,token.access_token);if(!verified.email_confirmed_at||!emailRegex.test(verified.email)||verified.id!==token.user.id)return oauthRedirect("error");
   return oauthRedirect("google",sessionCookies(token));
  }
  if(action==="session"){const u=await user(false);return json(u?await session(u):null);}
  if(!EMAIL_CODE_LOGIN_ENABLED&&(action==="otp"||action==="verify"))throw new ApiError(503,"Acesso por código temporariamente indisponível. Continue com Google.");
  if(action==="otp"){const email=mail(body.email);await limit("otp-ip",ip,40);await limit("otp-email",email,10);await auth("otp","POST",{email,create_user:true});return json({ok:true});}
  if(action==="verify"){const email=mail(body.email),token=str(body.code,10);if(!/^\d{6,10}$/.test(token))bad("Código inválido.");await limit("verify-ip",ip,40);await limit("verify-email",email,15);let result:AuthToken;try{result=await auth<AuthToken>("verify","POST",{email,token,type:"email"});}catch(e){if(e instanceof ApiError&&e.status===429)throw e;throw new ApiError(400,"Código inválido ou expirado.");}if(!result.user.email_confirmed_at)throw new ApiError(400,"E-mail não confirmado.");cookies.push(...sessionCookies(result));return json(await session(result.user),200,cookies);}
  if(action==="logout"){try{await user(false);if(currentAccess)await auth("logout?scope=local","POST",undefined,currentAccess);}catch{}return json({ok:true},200,clearSessionCookies());}
  if(action==="views"){if(cookie(request,"cafe_cookie_choice")!=="v1-analytics")return json({ok:true,counted:false});if(!Array.isArray(body.ids)||body.ids.length<1||body.ids.length>40)bad("Publicações inválidas.");const ids=[...new Set((body.ids as unknown[]).map(id))];let visitor=cookie(request,"cafe_visitor");if(!uuid.test(visitor)){visitor=crypto.randomUUID();cookies.push(setCookie("cafe_visitor",visitor,86400*30,secure));}await limit("view-ip",ip,160);await rest("rpc/cafe_record_engagement","POST",{p_posts:ids,p_visitor:visitor,p_kind:"view"});return json({ok:true},200,cookies);}
  if(action==="read"){if(cookie(request,"cafe_cookie_choice")!=="v1-analytics")return json({ok:true,counted:false},200,[setCookie("cafe_visitor","",0,secure)]);let visitor=cookie(request,"cafe_visitor");if(!uuid.test(visitor)){visitor=crypto.randomUUID();cookies.push(setCookie("cafe_visitor",visitor,86400*30,secure));}await limit("read-ip",ip,160);const postId=id(body.id);await rest("rpc/cafe_record_read","POST",{p_post:postId,p_visitor:visitor});if(body.from_feed===true)await rest("rpc/cafe_record_engagement","POST",{p_posts:[postId],p_visitor:visitor,p_kind:"click"});return json({ok:true},200,cookies);}
  if(action==="comment-preview"){
   if(!Array.isArray(body.ids)||body.ids.length<1||body.ids.length>40)bad("Publicações inválidas.");
   const ids=[...new Set((body.ids as unknown[]).map(id))];
   return json(await rest("rpc/cafe_comment_previews","POST",{p_posts:ids}));
  }
  if(action==="comments"){
   const postId=id(body.id),parent=body.parent==null?null:id(body.parent),offset=body.offset??0;
   if(typeof offset!=="number"||!Number.isInteger(offset)||offset<0||offset>10000)bad("Página inválida.");
   const viewer=body.personal===true?await user(false):null;
   return json(await rest("rpc/cafe_comment_list","POST",{p_post:postId,p_parent:parent,p_offset:offset,p_viewer:viewer?.id??null,p_admin:viewer?isAdmin(viewer):false}));
  }
  if(action==="comment-create"||action==="comment-like"||action==="comment-remove"||action==="comment-report"){
   const reader=await user();if(!reader||!await profile(reader))throw new ApiError(403,"Conclua seu cadastro para participar.");
   if(action!=="comment-remove")await ensureWritable(reader);
   if(action==="comment-report"){await limit("comment-report",reader.id,10);await rest("cafe_comment_reports?on_conflict=comment_id,reporter_id","POST",{comment_id:id(body.comment),reporter_id:reader.id,reason:str(body.reason,120)},"resolution=ignore-duplicates,return=minimal");return json({ok:true});}
   if(action==="comment-create"){
    const postId=id(body.id),parent=body.parent==null?null:id(body.parent),content=str(body.content,1000);
    await limit("comment-user",reader.id,20);if(ip!=="unknown")await limit("comment-ip",ip,60);
    if(!env.CAFE_TURNSTILE_SECRET_KEY)throw new ApiError(503,"Verificação de segurança ainda não configurada.");
    const payload=new URLSearchParams({secret:env.CAFE_TURNSTILE_SECRET_KEY,response:str(body.turnstile_token,2048)});if(ip!=="unknown")payload.set("remoteip",ip);
    let check:{success?:boolean;hostname?:string;action?:string};try{const verified=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:payload,signal:AbortSignal.timeout(8000)});if(!verified.ok)throw Error();check=await verified.json() as typeof check;}catch{throw new ApiError(503,"Verificação indisponível. Tente novamente.");}
    if(!check.success||check.hostname!=="cafecomia.cc"||check.action!=="comment")bad("Verificação inválida ou expirada. Tente novamente.");
    const ai=await moderateComment(content,runtime);const created=await rest<{decision:string;message?:string}>("rpc/cafe_moderated_comment","POST",{p_user:reader.id,p_post:postId,p_parent:parent,p_content:content,p_ai:ai});return json(created.decision==="published"?created:{...created,error:created.message},created.decision==="published"?200:created.decision==="rate"?429:created.decision==="blocked"?403:422);
   }
   if(action==="comment-like"){if(typeof body.enabled!=="boolean")bad("Reação inválida.");await limit("comment-like",reader.id,200);return json(await rest("rpc/cafe_comment_like","POST",{p_user:reader.id,p_comment:id(body.comment),p_enabled:body.enabled}));}
   await limit("comment-remove",reader.id,40);return json(await rest("rpc/cafe_comment_remove","POST",{p_user:reader.id,p_comment:id(body.comment),p_admin:isAdmin(reader)}));
  }
  if(action==="contact"){if(body.website)bad("Solicitação inválida.");await limit("contact-ip",ip,6);if(!env.CAFE_TURNSTILE_SECRET_KEY)throw new ApiError(503,"Verificação de segurança ainda não configurada.");const turnstileToken=str(body.turnstile_token,2048);const payload=new URLSearchParams({secret:env.CAFE_TURNSTILE_SECRET_KEY,response:turnstileToken});if(ip!=="unknown")payload.set("remoteip",ip);let check:{success?:boolean;hostname?:string;action?:string};try{const verified=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",body:payload,signal:AbortSignal.timeout(8000)});if(!verified.ok)throw Error();check=await verified.json() as typeof check;}catch{throw new ApiError(503,"Verificação indisponível. Tente novamente.");}if(!check.success||check.hostname!=="cafecomia.cc"||check.action!=="contact")bad("Verificação de segurança inválida ou expirada. Tente novamente.");await rest("cafe_contacts","POST",{name:str(body.name,120),email:mail(body.email),subject:str(body.subject,160),message:str(body.message,3000),email_status:"pending",email_updated_at:new Date().toISOString()});return json({ok:true});}
  if(coverAutomation||action==="automation-post"||action==="automation-edition"||action==="automation-upload-image"){
   const expected=env.CAFE_AUTOMATION_TOKEN;const actual=request.headers.get("authorization")?.replace(/^Bearer /,"")??"";
   if(!expected||expected.length<32||actual!==expected)throw new ApiError(403,"Automação não autorizada.");
   if(action.startsWith("automation-youtube-")){
    await limit("automation-youtube","editorial",30);
    const local=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());
    const today=["year","month","day"].map(k=>local.find(p=>p.type===k)?.value).join("-");
    const yesterday=new Date(Date.parse(today+"T00:00:00Z")-86400000).toISOString().slice(0,10);
    if(action==="automation-youtube-edition"){
     const fields="slug,title,summary,paragraphs,image_url,image_alt,content_type,published_at,editorial_score";
     const filter="cafe_posts?select="+fields+"&status=eq.published&published_at=gte."+encodeURIComponent(yesterday+"T00:00:00-03:00")+"&published_at=lt."+encodeURIComponent(today+"T00:00:00-03:00")+"&order=published_at.asc,id.asc";
     const posts:unknown[]=[];for(let offset=0;offset<10000;offset+=100){const page=await rest<unknown[]>(filter+"&limit=100&offset="+offset);posts.push(...page);if(page.length<100)break;if(offset===9900)throw new ApiError(413,"Edição excessivamente grande.");}
     const state=await rest<unknown[]>("cafe_youtube_editions?edition_date=eq."+yesterday+"&select=state,video_id");
     return json({date:yesterday,publish_at:today+"T09:00:00-03:00",posts,state:state[0]||null});
    }
    if(body.date!==yesterday)bad("Data inválida.");
    if(action==="automation-youtube-claim")return json(await rest("rpc/cafe_youtube_upload_claim","POST",{p_day:yesterday}));
    const video=str(body.video_id,11);if(!/^[A-Za-z0-9_-]{11}$/.test(video))bad("ID do vídeo inválido.");
    const next=body.state;if(next!=="uploaded"&&next!=="scheduled")bad("Estado inválido.");
    const prior=next==="uploaded"?"uploading":"uploaded";
    const rows=await rest<unknown[]>("cafe_youtube_editions?edition_date=eq."+yesterday+"&state=eq."+prior+(next==="scheduled"?"&video_id=eq."+video:"&video_id=is.null"),"PATCH",{state:next,video_id:video,updated_at:new Date().toISOString()},"return=representation");
    if(rows.length!==1)throw new ApiError(409,"Estado de upload divergente; confira o vídeo no YouTube.");return json({ok:true});
   }
   if(action==="automation-cover-claim"){await limit("automation-cover-claim","editorial",5);return json({work:await rest<unknown>("rpc/cafe_claim_cover_work","POST",{})});}
   if(action==="automation-cover-attach"){
    await limit("automation-cover-attach","editorial",10);
    const eventKey=str(body.event_key,500),coverUrl=url(body.image_url),source=url(body.source_page),alt=str(body.alt,300);
    const key=new URL(coverUrl).pathname.slice(1);
    if(new URL(coverUrl).origin!=="https://assets.cafecomia.cc"||!/^covers\/[0-9a-f]{64}\.(webp|jpg)$/.test(key))bad("Imagem fora da biblioteca.");
    const object=await getLibraryImage(runtime,key);if(!object)bad("Imagem não encontrada no R2.");await object.body.cancel();
    if(body.license!=="CC0"&&body.license!=="Public domain")bad("Licença não autorizada para seleção automática.");
    const result=await rest<{status:string;slug?:string}>("rpc/cafe_attach_automatic_cover","POST",{p_event_key:eventKey,p_evidence:{type:"image_candidate",url:coverUrl,source_page:source,alt,license:body.license,author:typeof body.artist==="string"?body.artist.slice(0,300):"",origin:"existing_web",visually_reviewed:true,rights_verified:true}});
    if(result.status==="attached")await invalidatePublic("posts",result.slug);return json(result);
   }
   if(action==="automation-upload-image"){await limit("automation-upload","editorial",40);try{return json({url:await uploadCover(request,runtime,env.CAFE_MEDIA_PUBLIC_URL)});}catch(e){throw new ApiError(400,e instanceof Error?e.message:"Falha no upload.");}}
   if(action==="automation-post"){const post=parsePost(body,"automatic",env.CAFE_MEDIA_PUBLIC_URL);await rest("cafe_posts?on_conflict=source_event_key","POST",post,"resolution=ignore-duplicates,return=minimal");await invalidatePublic("posts",post.slug);return json({ok:true});}
   const date=str(body.edition_date,10);const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(new Date());const localDate=["year","month","day"].map(k=>parts.find(p=>p.type===k)?.value).join("-");if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||date!==localDate)bad("A edição deve corresponder à data local atual.");
   if(!Array.isArray(body.slugs)||body.slugs.length<1||body.slugs.length>3)bad("Selecione de uma a três publicações.");
   const slugs=[...new Set((body.slugs as unknown[]).map(x=>str(x,180)))];if(slugs.length!==(body.slugs as unknown[]).length)bad("Publicações repetidas.");
   const overrides=new Map<string,{image_url:string;image_alt:string}>();
   if(body.images!==undefined){if(!Array.isArray(body.images)||body.images.length>3)bad("Imagens da edição inválidas.");for(const rawImage of body.images as unknown[]){if(!rawImage||typeof rawImage!=="object"||Array.isArray(rawImage))bad("Imagem da edição inválida.");const image=rawImage as Record<string,unknown>;const slug=str(image.slug,180);if(!slugs.includes(slug)||overrides.has(slug))bad("Imagem não corresponde a uma publicação da edição.");overrides.set(slug,{image_url:url(image.image_url),image_alt:str(image.image_alt,300)});}}
   const items=[];for(const slug of slugs){const rows=await rest<EditionItem[]>("cafe_posts?select=slug,title,summary,topic,image_url,image_alt&status=eq.published&published_at=lte."+encodeURIComponent(new Date().toISOString())+"&slug=eq."+encodeURIComponent(slug)+"&limit=1");if(!rows.length)bad("Publicação indisponível.");const override=overrides.get(slug);if(override&&(override.image_url!==rows[0].image_url||override.image_alt!==rows[0].image_alt))bad("A capa da Dose deve ser a capa original do artigo.");const item=illustratedEditionItem(rows[0]);if(!item.image_url)bad("Artigo sem capa válida.");items.push(item);}
   await rest("cafe_editions?on_conflict=edition_date","POST",{edition_date:date,title:str(body.title,180),items},"resolution=ignore-duplicates,return=minimal");await invalidatePublic("edition");return json({ok:true});
  }
  if(action.startsWith("admin-")){
   const editor=await admin();

   type InstagramPost={id:string;slug:string;title:string;image_url:string|null;published_at:string};
   type InstagramArt={post_id:string;status:"draft"|"ready";title:string;image_url:string|null;object_key:string|null;generated_at:string|null;selected_at:string;template_version:string;position:number;revision:string};
   const instagramFields="post_id,status,title,image_url,object_key,generated_at,selected_at,template_version,position,revision";
   async function instagramPost(postId:string){const rows=await rest<InstagramPost[]>("cafe_posts?select=id,slug,title,image_url,published_at&id=eq."+postId+"&status=eq.published&published_at=lte."+encodeURIComponent(new Date().toISOString())+"&limit=1");if(!rows[0])throw new ApiError(404,"Artigo não disponível.");return rows[0];}
   async function instagramArt(postId:string){const rows=await rest<InstagramArt[]>("cafe_instagram_artworks?select="+instagramFields+"&post_id=eq."+postId+"&limit=1");return rows[0];}
   function instagramBinary(stream:BodyInit,contentType:string,filename?:string){const h=new Headers({"Content-Type":contentType,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});if(filename)h.set("Content-Disposition",'attachment; filename="'+filename+'"');cookies.forEach(c=>h.append("Set-Cookie",c));return new Response(stream,{headers:h});}
   if(action==="admin-instagram-list"){
    const offset=Number.isSafeInteger(body.offset)&&Number(body.offset)>=0?Math.min(Number(body.offset),50000):0;
    const q=typeof body.q==="string"?body.q.trim().slice(0,120):"";
    const filter=q?"&title=ilike."+encodeURIComponent("*"+q.replace(/[*,()]/g,"")+"*"):"";
    const posts=await rest<InstagramPost[]>("cafe_posts?select=id,slug,title,image_url,published_at&status=eq.published&published_at=lte."+encodeURIComponent(new Date().toISOString())+"&order=published_at.desc,id.asc&limit=31&offset="+offset+filter);
    const page=posts.slice(0,30);const arts=page.length?await rest<InstagramArt[]>("cafe_instagram_artworks?select="+instagramFields+"&post_id=in.("+page.map(p=>p.id).join(",")+")"):[];
    return json({posts:page.map(p=>({...p,artwork:arts.find(a=>a.post_id===p.id)||null})),hasMore:posts.length>30});
   }
   if(action==="admin-instagram-select"){
    const post=await instagramPost(id(body.post_id));await limit("instagram-select",editor.id,100);
    await rest("cafe_instagram_artworks?on_conflict=post_id","POST",{post_id:post.id,title:post.title,image_url:post.image_url,selected_by:editor.id},"resolution=ignore-duplicates,return=minimal");
    return json({post,artwork:await instagramArt(post.id)});
   }
   if(action==="admin-instagram-unlock"){
    const postId=id(body.post_id),expectedRevision=id(body.revision);
    await instagramPost(postId);await limit("instagram-unlock",editor.id,60);
    // Only a deliberate admin action may reopen a completed artwork. Preserve the previous PNG until its replacement is saved.
    const rows=await rest<InstagramArt[]>("cafe_instagram_artworks?post_id=eq."+postId+"&status=eq.ready&revision=eq."+expectedRevision,"PATCH",{status:"draft",revision:crypto.randomUUID()},"return=representation");
    if(!rows.length)throw new ApiError(409,"A arte já foi alterada em outra sessão. Reabra a matéria.");
    return json({artwork:rows[0]});
   }
   if(action==="admin-instagram-draft"){
    const postId=id(body.post_id);const current=await instagramArt(postId);if(!current||current.status!=="draft")throw new ApiError(409,"Arte já concluída ou não selecionada.");
    const title=str(body.title,180),imageUrl=body.image_url?url(body.image_url):null;const position=body.position;if(typeof position!=="number"||!Number.isInteger(position)||position<0||position>100)bad("Enquadramento inválido.");
    // A social draft can use the registered source or an image from the project's library, never an arbitrary proxy URL.
    const post=await instagramPost(postId);
    if(imageUrl&&imageUrl!==post.image_url&&imageUrl!==current.image_url){const u=new URL(imageUrl),origin=new URL(env.CAFE_MEDIA_PUBLIC_URL||"https://assets.cafecomia.cc");if(u.origin!==origin.origin||!validMediaKey(decodeURIComponent(u.pathname.slice(1)))||u.pathname.startsWith("/avatars/"))bad("Selecione uma imagem da biblioteca ou do computador.");}
    const rows=await rest<InstagramArt[]>("cafe_instagram_artworks?post_id=eq."+postId+"&status=eq.draft","PATCH",{title,image_url:imageUrl,position,revision:crypto.randomUUID()},"return=representation");if(!rows.length)throw new ApiError(409,"Arte já concluída.");return json({artwork:rows[0]});
   }
   if(action==="admin-instagram-cover"){
    const postId=id(body.post_id);const art=await instagramArt(postId);if(!art||art.status!=="draft")throw new ApiError(409,"Abra uma arte em edição.");
    const post=await instagramPost(postId);await limit("instagram-cover",editor.id,300);
    let imageUrl=art.image_url;if(body.key!==undefined){if(!validMediaKey(body.key)||body.key.startsWith("avatars/"))bad("Imagem inválida.");imageUrl=mediaPublicUrl(env.CAFE_MEDIA_PUBLIC_URL,body.key as string);}
    try{const img=await getInstagramCover(runtime,env.CAFE_MEDIA_PUBLIC_URL,imageUrl,post.slug,imageUrl===post.image_url);return instagramBinary(img.bytes,img.contentType);}catch(e){throw new ApiError(422,e instanceof Error?e.message:"Não foi possível carregar a capa.");}
   }
   if(action==="admin-instagram-save"){
    const postId=id(new URL(request.url).searchParams.get("post_id"));const art=await instagramArt(postId);if(!art||art.status!=="draft")throw new ApiError(409,"Esta matéria já possui uma arte concluída ou não foi selecionada.");
    await instagramPost(postId);await limit("instagram-save",editor.id,60);
    if(request.headers.get("content-type")!=="image/png")throw new ApiError(415,"Envie um PNG de 1080 × 1350.");
    // Optimistic draft revision prevents saving a stale preview over a changed draft.
    const expectedRevision=id(request.headers.get("x-cafe-art-revision"));
    if(expectedRevision!==art.revision)throw new ApiError(409,"O rascunho foi alterado. Atualize a prévia.");
    let key:string;try{key=await saveInstagramPng(request,runtime,postId);}catch(e){throw new ApiError(400,e instanceof Error?e.message:"Não foi possível salvar o PNG.");}
    const rows=await rest<InstagramArt[]>("cafe_instagram_artworks?post_id=eq."+postId+"&status=eq.draft&revision=eq."+expectedRevision,"PATCH",{status:"ready",object_key:key,generated_at:new Date().toISOString()},"return=representation");
    if(!rows.length){await removeUncommittedInstagramPng(runtime,key).catch(()=>{});throw new ApiError(409,"A arte foi concluída ou alterada em outra sessão. Atualize a lista.");}
    return json({artwork:rows[0]});
   }
   if(action==="admin-instagram-download"){
    const postId=id(body.post_id);const art=await instagramArt(postId);if(!art||!art.object_key)throw new ApiError(404,"Ainda não existe um PNG salvo.");
    await limit("instagram-download",editor.id,300);const object=await readInstagramPng(runtime,art.object_key);if(!object)throw new ApiError(404,"PNG não encontrado no R2.");return instagramBinary(object,"image/png","cafe-com-ia-"+postId+".png");
   }

   if(action==="admin-community-users"){
    const offset=Number.isSafeInteger(body.offset)&&Number(body.offset)>=0?Math.min(Number(body.offset),50000):0;
    const q=typeof body.q==="string"?body.q.trim().slice(0,80):"";
    const rows=await rest<{user_id:string}[]>("rpc/cafe_moderation_users","POST",{p_offset:offset,p_query:q});
    const users=await Promise.all(rows.slice(0,30).map(async row=>{try{const account=await call<User>("/auth/v1/admin/users/"+row.user_id);return {...row,email:account.email};}catch{return {...row,email:null};}}));
    return json({users,hasMore:rows.length>30});
   }
   if(action==="admin-community-comments"){
    const offset=Number.isSafeInteger(body.offset)&&Number(body.offset)>=0?Math.min(Number(body.offset),50000):0,filter=body.user?"&user_id=eq."+id(body.user):"";
    const [comments,events,reports,mailQueue,terms]=await Promise.all([
     rest("cafe_comments?select=id,content,created_at,removed,user_id,post_id,cafe_reader_profiles(username),cafe_posts(title,slug)&order=created_at.desc&limit=30&offset="+offset+filter),
     rest("cafe_moderation_events?select=*&decision=eq.review&order=created_at.desc&limit=50"+filter),
     rest("cafe_comment_reports?select=*&resolved_at=is.null&order=created_at.desc&limit=50"),
     rest("cafe_moderation_mail?select=id,email,reason,kind,status,created_at&order=created_at.desc&limit=30"),
     rest("cafe_moderation_terms?select=*&order=term.asc&limit=500")
    ]);return json({comments,events,reports,mailQueue,terms});
   }
   if(action==="admin-community-user"){
    const target=id(body.user),operation=str(body.operation,30),reason=str(body.reason,300);
    const account=await call<User>("/auth/v1/admin/users/"+target);if(isAdmin(account))bad("Não é possível moderar uma conta administrativa.");
    const old=operation==="remove_avatar"?await readerState(target):null;const result=await rest("rpc/cafe_moderation_admin","POST",{p_admin:editor.id,p_target:target,p_action:operation,p_reason:reason});if(old?.avatar_url)await deleteReaderAvatar(runtime,old.avatar_url,target).catch(()=>{});return json(result);
   }
   if(action==="admin-community-review"){if(typeof body.approve!=="boolean")bad("Decisão inválida.");return json(await rest("rpc/cafe_moderation_review","POST",{p_admin:editor.id,p_event:id(body.event),p_approve:body.approve}));}
   if(action==="admin-community-remove"){return json(await rest("rpc/cafe_comment_remove","POST",{p_user:editor.id,p_comment:id(body.comment),p_admin:true}));}
   if(action==="admin-community-report"){await rest("cafe_comment_reports?id=eq."+id(body.report),"PATCH",{resolved_at:new Date().toISOString()});return json({ok:true});}
   if(action==="admin-community-term"){const term=str(body.term,100).normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/[^a-z0-9]+/g," ").trim();if(!term||!Number.isInteger(body.score)||Number(body.score)<1||Number(body.score)>10)bad("Termo inválido.");await rest("cafe_moderation_terms?on_conflict=term","POST",{term,reason:str(body.reason,120),score:body.score,active:body.active!==false},"resolution=merge-duplicates,return=minimal");return json({ok:true});}

   if(action==="admin-upload-image"){await limit("admin-upload",editor.id,40);try{return json({url:await uploadCover(request,runtime,env.CAFE_MEDIA_PUBLIC_URL)});}catch(e){throw new ApiError(400,e instanceof Error?e.message:"Falha no upload.");}}
   if(action==="admin-subscribers"){
    const offset=typeof body.offset==="number"&&Number.isInteger(body.offset)&&body.offset>=0&&body.offset<=50000?body.offset:0;
    const filter=body.filter==="all"?"":body.filter==="inactive"?"&active=eq.false":"&active=eq.true";
    const rows=await rest<unknown[]>("cafe_newsletter_subscriptions?select=id,email,active,consented_at,welcome_status,source"+filter+"&order=consented_at.desc,id.asc&limit=31&offset="+offset);
    return json({rows:rows.slice(0,30),hasMore:rows.length>30});
   }
   if(action==="admin-metrics")return json(await rest("rpc/cafe_admin_metrics","POST",{}));
   if(action==="admin-dashboard")return json(await rest("rpc/cafe_admin_dashboard","POST",{}));
   if(action==="admin-media-list"){try{return json(await listCovers(runtime,env.CAFE_MEDIA_PUBLIC_URL,typeof body.cursor==="string"?body.cursor:undefined));}catch(e){throw new ApiError(400,e instanceof Error?e.message:"Biblioteca indisponível.");}}
   if(action==="admin-media-download"){
    if(!validMediaKey(body.key))throw new ApiError(400,"Arquivo inválido.");
    await limit("admin-media-download",editor.id,300);
    const object=await getLibraryImage(runtime,body.key);if(!object)throw new ApiError(404,"Imagem não encontrada.");
    const name=body.key.split("/").pop()||"imagem";const encoded=encodeURIComponent(name).replace(/['()*]/g,c=>"%"+c.charCodeAt(0).toString(16));
    const headers=new Headers({"Content-Type":"application/octet-stream","Content-Disposition":"attachment; filename*=UTF-8''"+encoded,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"});cookies.forEach(c=>headers.append("Set-Cookie",c));return new Response(object.body,{headers});
   }
   if(action==="admin-media-delete"){
    if(!validMediaKey(body.key))throw new ApiError(400,"Arquivo inválido.");
    if(!canDeleteMedia(body.key))throw new ApiError(403,"Fotos de perfil e arquivos do sistema estão protegidos.");
    await limit("admin-media-delete",editor.id,100);
    const imageUrl=mediaPublicUrl(env.CAFE_MEDIA_PUBLIC_URL,body.key);
    if(await rest<boolean>("rpc/cafe_media_in_use","POST",{p_url:imageUrl}))throw new ApiError(409,"Esta imagem está em uso em uma publicação, edição da newsletter ou pauta. Substitua a referência antes de excluir.");
    if(!await removeLibraryImage(runtime,body.key))throw new ApiError(404,"Imagem não encontrada.");
    return json({ok:true});
   }
   if(action==="admin-avatar"){
    if(body.author!=="manual"&&body.author!=="automatic")bad("Perfil editorial inválido.");
    const avatar=str(body.avatar,36000);const prefix="data:image/webp;base64,";if(!/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(avatar))bad("Envie uma imagem WebP válida.");
    let bytes="";try{bytes=atob(avatar.slice(prefix.length));}catch{bad("Imagem inválida.");}
    if(bytes.length<20||bytes.length>27000||bytes.slice(0,4)!=="RIFF"||bytes.slice(8,12)!=="WEBP"||!["VP8 ","VP8L","VP8X"].includes(bytes.slice(12,16)))bad("Imagem WebP inválida.");
    await rest("cafe_editorial_profiles?on_conflict=author","POST",{author:body.author,avatar,updated_at:new Date().toISOString()},"resolution=merge-duplicates,return=minimal");await invalidatePublic("profiles");return json({ok:true});
   }
   if(action==="admin-radar-list"){
    const status=body.status??"pending_review";
    if(typeof status!=="string"||!["pending_review","approved","rejected","published","all"].includes(status))bad("Filtro inválido.");
    const offset=body.offset??0;if(typeof offset!=="number"||!Number.isInteger(offset)||offset<0||offset>50000)bad("Página inválida.");
    const columns="event_key,headline,summary,paragraphs,topic,content_type,source_name,source_url,source_published_at,source_date_precision,editorial_score,relevance_reason,newsletter_eligible,status,discovered_at,youtube_url,evidence";
    const rows=await rest<unknown[]>("cafe_editorial_candidates?select="+columns+(status==="all"?"":"&status=eq."+status)+"&order=discovered_at.desc,event_key.asc&limit=21&offset="+offset);
    return json({rows:rows.slice(0,20),hasMore:rows.length>20});
   }
   if(action==="admin-radar-review"){
    const key=str(body.event_key,500),previous=body.previous,status=body.status;
    if(typeof previous!=="string"||!["pending_review","approved","rejected"].includes(previous)||typeof status!=="string"||!["pending_review","approved","rejected"].includes(status)||previous===status)bad("Revisão inválida.");
    const filter="eq.\""+key.replace(/\\/g,"\\\\").replace(/"/g,'\\"')+"\"";
    const rows=await rest<{event_key:string}[]>("cafe_editorial_candidates?event_key="+encodeURIComponent(filter)+"&status=eq."+previous+"&published_post_id=is.null","PATCH",{status},"return=representation");
    if(rows.length!==1)throw new ApiError(409,"A notícia mudou. Atualize a lista e tente novamente.");
    return json({ok:true});
   }
   if(action==="admin-list"){const offset=typeof body.offset==="number"&&Number.isInteger(body.offset)&&body.offset>=0&&body.offset<=50000?body.offset:0;const q=typeof body.q==="string"?body.q.trim().slice(0,120):"";const filter=(q?"&title=ilike."+encodeURIComponent("*"+q.replace(/[*,()]/g,"")+"*"):"")+(body.guides===true?"&paragraphs=cs."+encodeURIComponent("{"+GUIDE_MARKER+"}"):"");const [posts,settings]=await Promise.all([rest<unknown[]>("cafe_posts?select=*&order=published_at.desc,id.asc&limit=31&offset="+offset+filter),rest<Record<string,unknown>[]>("cafe_settings?id=eq.1")]);return json({posts:posts.slice(0,30),hasMore:posts.length>30,settings:{...settings[0],send_hour:String(settings[0]?.send_hour??"07:00").slice(0,5),smtp_ready:env.CAFE_SMTP_READY==="true"}});}
   if(action==="admin-post"){const post={...parsePost(body,"manual",env.CAFE_MEDIA_PUBLIC_URL),editorial_scope:body.editorial_scope==="general"?"general":"core"};if(body.id){const original=await rest<{author:string;slug:string;status:string}[]>("cafe_posts?select=author,slug,status&id=eq."+id(body.id));if(!original.length)bad("Publicação não encontrada.");if(body.format==="guide"&&original[0].author!=="manual")bad("Somente publicações manuais podem ser guias.");await rest("cafe_posts?id=eq."+id(body.id),"PATCH",{...post,slug:original[0].slug,author:original[0].author,status:body.format==="guide"&&body.publish_guide===true&&original[0].status==="draft"?"published":original[0].status,...(body.format==="guide"&&body.publish_guide===true&&original[0].status==="draft"?{published_at:new Date().toISOString()}:{}),updated_at:new Date().toISOString()});}else await rest("cafe_posts","POST",post);await invalidatePublic("posts");return json({ok:true});}
   if(action==="admin-unpublish"){await rest("cafe_posts?id=eq."+id(body.id),"PATCH",{status:"withdrawn",updated_at:new Date().toISOString()});await invalidatePublic("posts");return json({ok:true});}
   if(action==="admin-settings"){const hour=str(body.send_hour,5);if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(hour))bad("Horário inválido.");if(body.enabled===true&&env.CAFE_SMTP_READY!=="true")bad("Configure o SMTP antes de ativar.");await rest("cafe_settings?id=eq.1","PATCH",{sender_name:str(body.sender_name,120),sender_email:mail(body.sender_email),send_hour:hour,enabled:body.enabled===true});return json({ok:true});}
  }
  if(action==="unsubscribe-token"){const token=id(body.token);await limit("unsubscribe-token",ip,100);await rest("cafe_newsletter_subscriptions?unsubscribe_token=eq."+token,"PATCH",{active:false,newsletter_consent:false,cancelled_at:new Date().toISOString()},"return=minimal");return json({ok:true});}
  const u=await user();if(!u)throw new ApiError(401,"Entre com seu e-mail.");
  if(action==="profile-username"){
   await ensureWritable(u);const current=await profile(u);if(!current)bad("Conclua o cadastro.");if(usernameSyntax(body.username)===current)return json(await session(u));const username=await availableUsername(body.username);const state=await readerState(u.id);if(state?.username_locked_until&&Date.parse(state.username_locked_until)>Date.now())throw new ApiError(429,"Você já fez 3 alterações de @. A próxima estará disponível em "+new Date(state.username_locked_until).toLocaleString("pt-BR",{timeZone:"America/Sao_Paulo"})+".");
   try{await rest("cafe_reader_profiles?user_id=eq."+u.id,"PATCH",{username,username_changed_at:new Date().toISOString()});}catch(e){if(e instanceof ApiError&&e.status===409)throw new ApiError(409,"Este @ já está em uso.");throw e;}
   return json(await session(u));
  }
  if(action==="profile-avatar"){
   await ensureWritable(u);if(!await profile(u))bad("Conclua o cadastro.");await limit("profile-avatar",u.id,5);
   let avatar:string;try{avatar=await uploadCover(request,runtime,env.CAFE_MEDIA_PUBLIC_URL,"avatars/"+u.id+"/");}catch(e){bad(e instanceof Error?e.message:"Imagem inválida.");return json({});}
   const old=await readerState(u.id);await rest("cafe_reader_profiles?user_id=eq."+u.id,"PATCH",{avatar_url:avatar});if(old?.avatar_url&&old.avatar_url!==avatar)await deleteReaderAvatar(runtime,old.avatar_url,u.id).catch(()=>{});return json(await session(u));
  }
  if(action==="profile-email"){if(isAdmin(u))bad("Altere o e-mail administrativo diretamente nas configurações de segurança.");await ensureWritable(u);const email=mail(body.email);if(email===u.email.toLowerCase())bad("Informe um novo e-mail.");await limit("profile-email",u.id,3);await auth("user","PUT",{email},currentAccess);return json({ok:true});}
  if(action==="profile-email-verify"){
   const email=mail(body.email),token=str(body.code,10);if(!/^\d{6,10}$/.test(token))bad("Código inválido.");await limit("profile-email-verify",u.id,10);
   const result=await auth<Partial<AuthToken>&{message?:string}>("verify","POST",{email,token,type:"email_change"});
   if(result.user&&result.user.id!==u.id)throw new ApiError(403,"Conta inválida.");
   if(result.access_token&&result.refresh_token&&result.user?.id===u.id){cookies.push(...sessionCookies(result as AuthToken));return json({confirmed:true});}return json({confirmed:false});
  }
  if(action==="profile-delete-request"){if(isAdmin(u))bad("A conta administrativa não pode ser excluída aqui.");await limit("profile-delete",u.id,3);await auth("otp","POST",{email:u.email,create_user:false});return json({ok:true});}
  if(action==="profile-delete"){
   if(isAdmin(u)||body.confirm!=="EXCLUIR")bad("Confirme a exclusão.");const token=str(body.code,10);if(!/^\d{6,10}$/.test(token))bad("Código inválido.");await limit("profile-delete-verify",u.id,6);
   const proof=await auth<AuthToken>("verify","POST",{email:u.email,token,type:"email"});if(proof.user?.id!==u.id)throw new ApiError(403,"Verificação inválida.");
   await rest("cafe_newsletter_subscriptions?email=eq."+encodeURIComponent(u.email.toLowerCase()),"PATCH",{active:false,newsletter_consent:false,cancelled_at:new Date().toISOString()});
   await rest("cafe_comments?user_id=eq."+u.id,"PATCH",{removed:true,content:"Comentário removido."});await rest("cafe_moderation_events?user_id=eq."+u.id,"PATCH",{content:null});
   const old=await readerState(u.id);await call("/auth/v1/admin/users/"+u.id,"DELETE");if(old?.avatar_url)await deleteReaderAvatar(runtime,old.avatar_url,u.id).catch(()=>{});return json({ok:true},200,clearSessionCookies());
  }
  async function signupNewsletter(){
   if(body.newsletter_consent!==true)return;
   const email=mail(u!.email),now=new Date().toISOString();
   const consent={newsletter_consent:true,consent_origin:"account_signup",consent_version:"2026-12-01",terms_accepted:true,terms_accepted_at:now,terms_version:"2026-12-01",confirmation_method:"verified_account"};
   await rest("cafe_newsletter_subscriptions?on_conflict=email","POST",{...consent,email,active:true,consented_at:now,confirmed_at:u!.email_confirmed_at??now,cancelled_at:null,welcome_status:"pending",welcome_updated_at:now,unsubscribe_token:crypto.randomUUID(),confirm_token:crypto.randomUUID()},"resolution=ignore-duplicates,return=minimal");
   await rest("cafe_newsletter_subscriptions?email=eq."+encodeURIComponent(email)+"&active=eq.false&cancelled_at=is.null","PATCH",{...consent,active:true,consented_at:now,confirmed_at:u!.email_confirmed_at??now,welcome_status:"pending",welcome_updated_at:now},"return=minimal");
  }
  if(action==="complete-profile"){
   if(body.terms_accepted!==true||body.newsletter_consent!==true)throw new ApiError(400,"Aceite os Termos de Uso e autorize a newsletter para concluir o cadastro.");
   const current=await profile(u);if(current){return json(await session(u));}
   const username=await availableUsername(body.username);
   await limit("profile",u.id,20);
   try{await rest("cafe_reader_profiles","POST",{user_id:u.id,username,terms_accepted:true,terms_accepted_at:new Date().toISOString(),terms_version:"2026-12-01"});}catch(e){if(e instanceof ApiError&&e.status===409){const saved=await profile(u);if(saved){return json(await session(u));}throw new ApiError(409,"Esse usuário já está em uso. Escolha outro.");}throw e;}
   await signupNewsletter();return json(await session(u));
  }
  if(["reactions","reactions-batch","react","saved"].includes(action)&&!await profile(u))throw new ApiError(403,"Conclua seu cadastro com um nome de usuário.");

  if(action==="subscribe"){
   if(body.terms_accepted!==true||body.newsletter_consent!==true)throw new ApiError(400,"Aceite os Termos de Uso e autorize o recebimento da newsletter.");
   if(!await profile(u))throw new ApiError(403,"Conclua seu cadastro antes de assinar.");
   await limit("newsletter-subscribe",u.id,10);
   const email=mail(u.email),now=new Date().toISOString();
   const subscription={email,active:true,newsletter_consent:true,consent_origin:"newsletter_signup",consent_version:"2026-12-01",terms_accepted:true,terms_accepted_at:now,terms_version:"2026-12-01",confirmation_method:"verified_account",consented_at:now,confirmed_at:now,cancelled_at:null,welcome_status:"pending",welcome_updated_at:now,unsubscribe_token:crypto.randomUUID(),confirm_token:crypto.randomUUID()};
   await rest("cafe_newsletter_subscriptions?on_conflict=email","POST",subscription,"resolution=ignore-duplicates,return=minimal");
   await rest("cafe_newsletter_subscriptions?email=eq."+encodeURIComponent(email)+"&active=eq.false","PATCH",subscription,"return=minimal");
   return json({ok:true});
  }
  if(action==="unsubscribe"){await rest("cafe_newsletter_subscriptions?email=eq."+encodeURIComponent(u.email.toLowerCase()),"PATCH",{active:false,newsletter_consent:false,cancelled_at:new Date().toISOString()});return json({ok:true});}
  if(action==="reactions-batch"){
   if(!Array.isArray(body.ids)||body.ids.length<1||body.ids.length>40)bad("Selecione até 40 publicações.");
   const ids=[...new Set((body.ids as unknown[]).map(id))];
   const rows=await rest<{kind:string;post_id:string}[]>("cafe_reactions?select=kind,post_id&user_id=eq."+u.id+"&post_id=in.("+ids.join(",")+")");
   const out:Record<string,{liked:boolean;saved:boolean}>={};
   for(const postId of ids)out[postId]={liked:false,saved:false};
   for(const row of rows){const state=out[row.post_id];if(state){if(row.kind==="like")state.liked=true;if(row.kind==="save")state.saved=true;}}
   return json(out);
  }
  if(action==="reactions"){const rows=await rest<{kind:string}[]>("cafe_reactions?select=kind&user_id=eq."+u.id+"&post_id=eq."+id(body.id));return json({liked:rows.some(r=>r.kind==="like"),saved:rows.some(r=>r.kind==="save")});}
  if(action==="react"){await ensureWritable(u);if(body.kind!=="like"&&body.kind!=="save"||typeof body.enabled!=="boolean")bad("Reação inválida.");await limit("reaction",u.id,200);await rest("rpc/cafe_react","POST",{p_user:u.id,p_post:id(body.id),p_kind:body.kind,p_enabled:body.enabled});return json({ok:true});}
  if(action==="saved"){const rows=await rest<{cafe_posts:Record<string,unknown>|null}[]>("cafe_reactions?select=cafe_posts(*)&user_id=eq."+u.id+"&kind=eq.save&order=created_at.desc&limit=200");return json(rows.map(r=>r.cafe_posts).filter(p=>p&&p.status==="published"&&typeof p.published_at==="string"&&p.published_at<=new Date().toISOString()));}
  return json({error:"Operação não encontrada."},404);
 }catch(e){if(callback)return oauthRedirect("error");if(e instanceof ApiError)return json({error:e.message},e.status);return json({error:"Não foi possível concluir a operação."},500);}
}
