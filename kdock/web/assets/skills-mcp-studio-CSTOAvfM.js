function R(d){const y=String(d||"").replace(/\r\n/g,`
`),b=y.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);if(!b)return{name:"",description:"",body:y.trim(),extraLines:[]};let r="",_="";const h=[];for(const k of b[1].split(`
`)){const v=k.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);if(!v){k.trim()&&h.push(k);continue}const T=v[1].toLowerCase(),E=v[2].trim().replace(/^["']|["']$/g,"");T==="name"?r=E:T==="description"?_=E:h.push(k)}return{name:r,description:_,body:b[2].replace(/^\n+/,""),extraLines:h}}function F({name:d,description:y,body:b,extraLines:r=[]}){const _=k=>{const v=String(k||"").trim();return/[:#\n]/.test(v)?JSON.stringify(v):v},h=[`name: ${_(d)}`];String(y||"").trim()&&h.push(`description: ${_(y)}`);for(const k of r)k&&k.trim()&&h.push(k);return`---
${h.join(`
`)}
---

${String(b||"").trimEnd()}
`}function Y(d){const y=[];let b="",r="";for(let _=0;_<d.length;_+=1){const h=d[_];r?h===r?r="":b+=h:h==='"'||h==="'"?r=h:/\s/.test(h)?b&&(y.push(b),b=""):b+=h}return b&&y.push(b),y}function le(d){return(d||[]).map(y=>{const b=String(y??"");return/\s/.test(b)&&!/^".*"$/.test(b)?`"${b}"`:b}).join(" ")}function z(d){const y=String(d||"").trim();if(!y)return{servers:[],error:""};let b;try{b=JSON.parse(y)}catch(k){return{servers:[],error:k.message||"Invalid JSON"}}if(!b||typeof b!="object"||Array.isArray(b))return{servers:[],error:"Root JSON must be an object"};const r=k=>{const v={};if(k&&typeof k=="object"&&!Array.isArray(k))for(const[T,E]of Object.entries(k))T.trim()&&E!=null&&(v[T.trim()]=String(E));return v},_=(k,v)=>{if(!v||typeof v!="object"||Array.isArray(v))return null;const T=String(k||v.id||v.name||"").trim(),E=typeof v.url=="string"?v.url.trim():typeof v.serverUrl=="string"?v.serverUrl.trim():"",j=typeof v.command=="string"?v.command.trim():"";if(!T||!E&&!j)return null;const D=Array.isArray(v.args)?v.args.map(H=>String(H)):typeof v.args=="string"?Y(v.args):[];return{id:T,name:String(v.name||T).trim(),command:j,args:j?D:[],env:r(v.env),url:E||void 0,headers:r(v.headers),enabled:v.enabled!==!1}},h=[];if(b.mcpServers&&typeof b.mcpServers=="object"&&!Array.isArray(b.mcpServers))for(const[k,v]of Object.entries(b.mcpServers)){const T=_(k,v);T&&h.push(T)}else if(b.command||b.url||b.serverUrl){const k=_(b.id||b.name||"mcp-server",b);k&&h.push(k)}else for(const[k,v]of Object.entries(b)){const T=_(k,v);T&&h.push(T)}return h.length?{servers:h,error:""}:{servers:[],error:"No valid MCP server found (need id + command or url)"}}const V=[{label:"Filesystem (stdio)",id:"filesystem",mode:"local",command:"npx",args:"-y @modelcontextprotocol/server-filesystem D:\\workspace",url:"",env:""},{label:"Fetch (stdio)",id:"fetch",mode:"local",command:"uvx",args:"mcp-server-fetch",url:"",env:""},{label:"GitHub (stdio)",id:"github",mode:"local",command:"npx",args:"-y @modelcontextprotocol/server-github",url:"",env:"GITHUB_PERSONAL_ACCESS_TOKEN=<YOUR_TOKEN>"},{label:"Remote HTTP",id:"remote-mcp",mode:"remote",command:"",args:"",url:"https://example.com/mcp",env:"Authorization=Bearer <YOUR_TOKEN>"}];function m(d){return String(d??"").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;")}function ie(d){const y={};for(const b of String(d||"").split(/\r?\n/)){const r=b.trim();if(!r||r.startsWith("#"))continue;const _=r.indexOf("=");_>0&&(y[r.slice(0,_).trim()]=r.slice(_+1).trim())}return y}function re(d){return Object.entries(d||{}).map(([y,b])=>`${y}=${b}`).join(`
`)}function ce({invoke:d,dlgOpen:y,agConfirm:b,toast:r,getLang:_,getGlobalSkills:h,getSkillsError:k=()=>"",getMcps:v,getMcpsError:T=()=>"",getCurrentWorkspace:E,onSkillsReload:j,onMcpsReload:D}){const H=()=>_()==="en",e=(s,l)=>H()?l:s,n=s=>document.getElementById(s),t={tab:"skills",scopeFilter:"all",search:"",archiveOpen:!1,wsList:[],selectedWs:"",wsSkills:[],archiveList:[],slashList:[],skillsDir:"",slashDir:"",guidanceText:"",guidancePath:"",guidanceLoaded:!1,editingSkill:null,editingSlash:null,mounted:!1};async function A(){const[s,l,a,u,c]=await Promise.all([d("agent_workspaces").catch(()=>[]),d("agent_skill_archive").catch(()=>[]),d("agent_slash_list").catch(()=>[]),d("agent_skills_dir").catch(()=>""),d("agent_slash_dir").catch(()=>"")]);t.wsList=Array.isArray(s)?s:[];const g=E()||"";if((!t.selectedWs||!t.wsList.some(p=>p.path===t.selectedWs))&&(t.selectedWs=g&&t.wsList.some(p=>p.path===g)?g:t.wsList[0]?.path||g||""),t.wsSkills=t.selectedWs?await d("agent_skills_workspace",{workspace:t.selectedWs}).catch(()=>[]):[],Array.isArray(t.wsSkills)||(t.wsSkills=[]),t.archiveList=Array.isArray(l)?l:[],t.slashList=Array.isArray(a)?a:[],t.skillsDir=u||"",t.slashDir=c||"",!t.guidanceLoaded){const p=await d("agent_guidance_get",{workspace:null}).catch(()=>null);p&&(t.guidanceText=p.global||"",t.guidancePath=p.globalPath||"",t.guidanceLoaded=!0)}S()}function W(){const s=(h()||[]).map(c=>({...c,_scope:"global",_ws:""})),l=(t.wsSkills||[]).map(c=>({...c,_scope:"workspace",_ws:t.selectedWs,enabled:!0}));let a=t.scopeFilter==="global"?s:t.scopeFilter==="workspace"?l:[...s,...l];const u=t.search.trim().toLowerCase();return u&&(a=a.filter(c=>`${c.slug||""} ${c.name||""} ${c.description||""}`.toLowerCase().includes(u))),a}async function O(s){if(!s){const l=t.scopeFilter==="workspace"&&t.selectedWs?"workspace":"global";t.editingSkill={isNew:!0,scope:l,workspace:l==="workspace"?t.selectedWs:"",origSlug:"",name:"",description:"",body:"",extraLines:[],rawMode:!1,rawText:""},S(),setTimeout(()=>n("sk-ed-name")?.focus(),0);return}try{const l=s._scope==="workspace"?await d("agent_skill_read",{name:s.slug,scope:"workspace",workspace:s._ws}):await d("agent_skill_read",{name:s.slug}),a=R(l);t.editingSkill={isNew:!1,scope:s._scope,workspace:s._ws||"",origSlug:s.slug,name:a.name||s.slug,description:a.description||s.description||"",body:a.body||"",extraLines:a.extraLines||[],rawMode:!1,rawText:String(l||"")},S()}catch(l){r(String(l),!0)}}function q(){if(!t.editingSkill)return;const s=t.editingSkill;if(s.rawMode){const l=n("sk-ed-raw");l&&(s.rawText=l.value);const a=n("sk-ed-name");a&&(s.name=a.value.trim())}else n("sk-ed-name")&&(s.name=n("sk-ed-name").value.trim()),n("sk-ed-desc")&&(s.description=n("sk-ed-desc").value.trim()),n("sk-ed-body")&&(s.body=n("sk-ed-body").value),n("sk-ed-scope")&&(s.scope=n("sk-ed-scope").value==="workspace"?"workspace":"global"),s.scope==="workspace"&&n("sk-ed-ws")&&(s.workspace=n("sk-ed-ws").value),s.rawText=F(s)}async function X(){q();const s=t.editingSkill;if(!s)return;const l=(s.name||s.origSlug||"").trim();if(!l)return r(e("请先填写技能名称","Please enter a skill name"),!0);if(s.scope==="workspace"&&!s.workspace)return r(e("请先选择目标工作区","Please select a workspace"),!0);const a=s.rawMode?s.rawText:F({...s,name:l});try{await d("agent_skill_save",{name:l,content:a,scope:s.scope,workspace:s.scope==="workspace"?s.workspace:null}),r(e("技能已保存","Skill saved")),t.editingSkill=null,await j(),await A()}catch(u){r(String(u),!0)}}async function J(s){const l=s._scope==="workspace"?e("工作区（删除前会自动归档备份）","workspace (archived automatically)"):e("全局","global");if(await b(e(`确认删除技能「${s.slug}」？（${l}）`,`Delete skill "${s.slug}"? (${l})`),e("删除技能","Delete skill"),!0))try{await d("agent_skill_delete",{name:s.slug,scope:s._scope,workspace:s._scope==="workspace"?s._ws:null}),r(e(`已删除技能 ${s.slug}`,`Deleted skill ${s.slug}`)),t.editingSkill?.origSlug===s.slug&&(t.editingSkill=null),await j(),await A()}catch(u){r(String(u),!0)}}async function Z(s){const l=t.selectedWs||t.wsList[0]?.path||"";if(!l)return r(e("还没有工作区，请先在 Agent 侧栏创建一个工作区","Create a workspace in Agent first"),!0);const a=t.wsList.find(c=>c.path===l)?.name||l;if(await b(e(`把「${s.slug}」转为工作区「${a}」专属？
（原全局文件会先备份到归档，再移入工作区）`,`Move "${s.slug}" to workspace "${a}"?
(A backup is saved to Archive first.)`),e("转为工作区专属","Move to workspace"),!1))try{const c=await d("agent_skill_convert",{name:s.slug,workspace:l});r(e("已移入工作区：","Moved to workspace: ")+(c?.detail||a)),await j(),await A()}catch(c){r(String(c),!0)}}function Q(s){if(t.editingSkill){const i=t.editingSkill,x=t.wsList.map(M=>`<option value="${m(M.path)}" ${M.path===i.workspace?"selected":""}>${m(M.name||M.path)}</option>`).join("");s.innerHTML=`
        <div class="sms-ed-head">
          <button type="button" id="sk-ed-back" class="btn small">← ${e("返回列表","Back")}</button>
          <strong class="sms-ed-title">${i.isNew?e("新建技能","New skill"):`${e("编辑技能","Edit skill")} · ${m(i.origSlug)}`}</strong>
          <span class="sms-pill ${i.scope==="workspace"?"ok":"pri"}">${i.scope==="workspace"?e("工作区","Workspace"):e("全局","Global")}</span>
          <span class="grow"></span>
          <div class="seg sms-mode-seg">
            <label><input type="radio" name="sk-ed-mode" value="form" ${i.rawMode?"":"checked"} /> ${e("表单","Form")}</label>
            <label><input type="radio" name="sk-ed-mode" value="raw" ${i.rawMode?"checked":""} /> ${e("源码","Raw MD")}</label>
          </div>
        </div>
        <div class="sms-ed-card">
          <div class="sms-ed-grid">
            <label class="sms-field">
              <span>${e("技能名称","Skill name")}</span>
              <input id="sk-ed-name" value="${m(i.name)}" placeholder="${e("例如 stm32-flash 或 串口排查","e.g. uart-debug")}" ${i.isNew?"":"readonly"} />
            </label>
            ${i.isNew?`
              <label class="sms-field">
                <span>${e("保存范围","Scope")}</span>
                <select id="sk-ed-scope">
                  <option value="global" ${i.scope==="global"?"selected":""}>${e("全局（所有工作区共用）","Global (all workspaces)")}</option>
                  ${t.wsList.length?`<option value="workspace" ${i.scope==="workspace"?"selected":""}>${e("工作区专属（随项目保存）","Workspace only")}</option>`:""}
                </select>
              </label>
            `:`
              <div class="sms-field">
                <span>${e("当前路径范围","Scope")}</span>
                <div class="sms-readonly">${i.scope==="workspace"?m(i.workspace):e("全局技能目录","Global skills directory")}</div>
              </div>
            `}
          </div>
          ${i.isNew&&i.scope==="workspace"&&t.wsList.length?`
            <label class="sms-field">
              <span>${e("目标工作区","Target workspace")}</span>
              <select id="sk-ed-ws">${x}</select>
            </label>
          `:""}
          ${i.rawMode?`
            <label class="sms-field">
              <span>SKILL.md ${e("完整源码（含 YAML frontmatter）","raw source (with YAML frontmatter)")}</span>
              <textarea id="sk-ed-raw" rows="13" class="sms-codearea">${m(i.rawText)}</textarea>
            </label>
          `:`
            <label class="sms-field">
              <span>${e("触发说明 (description)","Trigger description")}</span>
              <input id="sk-ed-desc" value="${m(i.description)}" placeholder="${e("简述何时使用此技能（写入系统索引，帮助 Agent 自动命中）","When should the Agent load this skill?")}" />
            </label>
            <label class="sms-field">
              <span>${e("技能正文 (Markdown)","Skill instructions (Markdown)")}</span>
              <textarea id="sk-ed-body" rows="11" class="sms-codearea" placeholder="${e("编写操作步骤、命令模板与注意事项…","Write steps, commands, and guardrails...")}">${m(i.body)}</textarea>
            </label>
          `}
          <div class="sms-ed-foot">
            ${i.isNew?"":`<button type="button" id="sk-ed-del" class="btn small danger">${e("删除技能","Delete")}</button>`}
            <span class="grow"></span>
            <button type="button" id="sk-ed-cancel" class="btn small">${e("取消","Cancel")}</button>
            <button type="button" id="sk-ed-save" class="btn small primary">${e("保存技能","Save skill")}</button>
          </div>
        </div>
      `,n("sk-ed-back").onclick=()=>{t.editingSkill=null,S()},n("sk-ed-cancel").onclick=()=>{t.editingSkill=null,S()},n("sk-ed-save").onclick=()=>void X(),n("sk-ed-del")&&(n("sk-ed-del").onclick=()=>void J({slug:i.origSlug,_scope:i.scope,_ws:i.workspace})),n("sk-ed-scope")&&(n("sk-ed-scope").onchange=()=>{q(),i.scope==="workspace"&&!i.workspace&&(i.workspace=t.selectedWs||t.wsList[0]?.path||""),S()}),s.querySelectorAll('input[name="sk-ed-mode"]').forEach(M=>{M.onchange=()=>{if(q(),M.value==="raw")i.rawText=F(i),i.rawMode=!0;else{const P=R(i.rawText);P.name&&i.isNew&&(i.name=P.name),i.description=P.description,i.body=P.body,i.extraLines=P.extraLines,i.rawMode=!1}S()}});return}const l=h()||[],a=String(k()||"").trim(),u=l.length+t.wsSkills.length,c=l.filter(i=>i.enabled).length,g=W(),p=u>0,w=t.wsList.map(i=>`<option value="${m(i.path)}" ${i.path===t.selectedWs?"selected":""}>${m(i.name||i.path)}</option>`).join(""),f=async()=>{try{const i=await y({title:e("导入技能：选择 SKILL.md","Import skill: choose SKILL.md"),multiple:!1,directory:!1,filters:[{name:e("技能文件","Skill"),extensions:["md"]},{name:e("所有文件","All files"),extensions:["*"]}]});if(!i)return;const x=typeof i=="string"?i:i.path;if(!x)return;const M=await d("agent_skill_import",{path:x});r(e("已导入技能 → ","Imported skill → ")+(M?.path||"")),await j(),await A()}catch(i){r(String(i),!0)}};s.innerHTML=`
      <div class="sms-toolbar">
        ${p?`
          <div class="sms-pills" role="tablist">
            <button type="button" class="sms-filter ${t.scopeFilter==="all"?"active":""}" data-sf="all">${e("全部","All")} <span>${u}</span></button>
            <button type="button" class="sms-filter ${t.scopeFilter==="global"?"active":""}" data-sf="global">${e("全局","Global")} <span>${l.length}</span></button>
            <button type="button" class="sms-filter ${t.scopeFilter==="workspace"?"active":""}" data-sf="workspace">${e("工作区","Workspace")} <span>${t.wsSkills.length}</span></button>
          </div>
        `:`<span class="lb">${e("技能库","Skills library")}</span>`}
        <span class="grow"></span>
        ${p?`<button type="button" id="sk-btn-new" class="btn small primary">＋ ${e("新建","New")}</button>`:""}
        ${p?`<button type="button" id="sk-btn-import" class="btn small">${e("导入…","Import…")}</button>`:""}
        ${p||t.archiveList.length>0||t.archiveOpen?`<button type="button" id="sk-btn-archive" class="btn small ${t.archiveOpen?"active":""}">${e("归档","Archive")}${t.archiveList.length?` (${t.archiveList.length})`:""}</button>`:""}
        <button type="button" id="sk-btn-dir" class="btn small" title="${m(t.skillsDir)}">${e("目录","Folder")}</button>
      </div>
      ${p?`
        <div class="sms-subbar">
          <input id="sk-search" class="sms-search" value="${m(t.search)}" placeholder="${e("搜索技能名称或触发说明…","Filter skills by name or description...")}" />
          ${t.wsList.length>0&&t.scopeFilter!=="global"?`
            <select id="sk-ws-pick" class="tight sms-ws-sel" title="${e("切换工作区","Select workspace")}">${w}</select>
          `:""}
          <span class="lb sms-stat">${e(`全局已启用 ${c}/${l.length}`,`${c}/${l.length} global enabled`)}</span>
        </div>
      `:""}
      ${t.archiveOpen?`
        <div class="sms-drawer">
          <div class="sms-drawer-head">
            <strong>${e("技能归档备份","Archived skill backups")}</strong>
            <span class="lb">${e("转为工作区或删除工作区技能时自动备份于此","Automatic backups created before move/delete")}</span>
            <span class="grow"></span>
            <button type="button" id="sk-archive-close" class="btn small">${e("收起","Close")}</button>
          </div>
          <div id="sk-archive-items" class="sms-drawer-list"></div>
        </div>
      `:""}
      <div id="sk-cards" class="sms-list"></div>
      ${t.skillsDir?`<div class="sms-foot-hint">${e("全局技能目录：","Global skills dir: ")}<code>${m(t.skillsDir)}</code></div>`:""}
    `,s.querySelectorAll(".sms-filter").forEach(i=>{i.onclick=()=>{t.scopeFilter=i.dataset.sf,S()}});const $=n("sk-search");$&&($.oninput=i=>{t.search=i.target.value,K(null,f,a,u)});const L=n("sk-ws-pick");L&&(L.onchange=async i=>{t.selectedWs=i.target.value,t.wsSkills=t.selectedWs?await d("agent_skills_workspace",{workspace:t.selectedWs}).catch(()=>[]):[],Array.isArray(t.wsSkills)||(t.wsSkills=[]),S()}),n("sk-btn-new")&&(n("sk-btn-new").onclick=()=>void O(null)),n("sk-btn-import")&&(n("sk-btn-import").onclick=()=>void f()),n("sk-btn-archive")&&(n("sk-btn-archive").onclick=()=>{t.archiveOpen=!t.archiveOpen,S()}),n("sk-archive-close")&&(n("sk-archive-close").onclick=()=>{t.archiveOpen=!1,S()}),n("sk-btn-dir").onclick=async()=>{try{const i=t.scopeFilter==="workspace"&&t.selectedWs?`${t.selectedWs}\\.kdock_skill`:t.skillsDir||await d("agent_skills_dir");i&&await d("open_folder",{path:i})}catch(i){r(String(i),!0)}},t.archiveOpen&&ee(),K(g,f,a,u)}function ee(){const s=n("sk-archive-items");if(s){if(s.innerHTML="",!t.archiveList.length){s.innerHTML=`<div class="sms-empty-mini">${e("当前没有归档记录","No archived backups yet")}</div>`;return}for(const l of t.archiveList){const a=document.createElement("div");a.className="sms-mini-row",a.innerHTML=`
        <div class="sms-mini-copy">
          <strong>${m(l.slug)}</strong>
          <span>${((l.size||0)/1024).toFixed(1)} KB · ${l.from==="workspace"?e("来自工作区","From workspace"):e("来自全局","From global")}</span>
        </div>
        <div class="sms-mini-acts">
          <button type="button" class="btn small act-g">${e("还原到全局","Restore global")}</button>
          ${l.workspace?`<button type="button" class="btn small act-w">${e("还原到工作区","Restore workspace")}</button>`:""}
          <button type="button" class="btn small danger act-d">${e("删除","Delete")}</button>
        </div>
      `,a.querySelector(".act-g").onclick=async()=>{try{await d("agent_skill_archive_restore",{name:l.slug,scope:"global"}),r(e("已还原到全局技能","Restored to global skills")),await j(),await A()}catch(c){r(String(c),!0)}};const u=a.querySelector(".act-w");u&&(u.onclick=async()=>{try{await d("agent_skill_archive_restore",{name:l.slug,scope:"workspace",workspace:l.workspace}),r(e("已还原到工作区","Restored to workspace")),await A()}catch(c){r(String(c),!0)}}),a.querySelector(".act-d").onclick=async()=>{if(await b(e(`永久删除归档「${l.slug}」？删除后无法恢复。`,`Permanently delete archive "${l.slug}"?`),e("删除归档","Delete archive"),!0))try{await d("agent_skill_archive_delete",{name:l.slug}),await A()}catch(g){r(String(g),!0)}},s.appendChild(a)}}}function K(s,l,a="",u=null){const c=n("sk-cards");if(!c)return;const g=s||W(),p=u??(h()||[]).length+t.wsSkills.length,w=a||String(k()||"").trim();if(c.innerHTML="",w&&!p){c.innerHTML=`
        <div class="sms-empty">
          <strong>${e("读取技能列表失败","Failed to load skills")}</strong>
          <p>${m(w)}</p>
          <div class="sms-empty-acts">
            <button type="button" class="btn small primary empty-retry">${e("重试","Retry")}</button>
          </div>
        </div>
      `,c.querySelector(".empty-retry").onclick=async()=>{await j(),await A()};return}if(!g.length){const f=p>0;c.innerHTML=`
        <div class="sms-empty">
          <strong>${f?e("没有匹配的技能","No matching skills"):e("还没有配置技能","No skills yet")}</strong>
          <p>${f?e("当前筛选或搜索条件下没有找到技能。","No skills match the current filter or search query."):e("技能是按需读取的流程文件（SKILL.md）：只在系统索引中占一行描述，命中时再读取正文。","Skills are on-demand workflow guides (SKILL.md) that stay lightweight until needed.")}</p>
          <div class="sms-empty-acts">
            ${f?`<button type="button" class="btn small empty-clear">${e("清除筛选","Clear filter")}</button>`:`<button type="button" class="btn small primary empty-new">＋ ${e("新建技能","Create skill")}</button>
                 <button type="button" class="btn small empty-imp">${e("导入 SKILL.md","Import SKILL.md")}</button>`}
          </div>
        </div>
      `;const $=c.querySelector(".empty-clear");$&&($.onclick=()=>{t.search="",t.scopeFilter="all",S()});const L=c.querySelector(".empty-new");L&&(L.onclick=()=>void O(null));const i=c.querySelector(".empty-imp");i&&(i.onclick=()=>l?void l():n("sk-btn-import")?.click());return}for(const f of g){const $=document.createElement("div");$.className="sms-card"+(f.enabled?"":" off");const L=Number.isFinite(f.size)?`${(f.size/1024).toFixed(1)} KB`:"",i=f._scope==="global";$.innerHTML=`
        <div class="sms-card-main">
          <div class="sms-card-top">
            <strong class="sms-card-name" title="${m(f.path||"")}">${m(f.slug)}</strong>
            <span class="sms-pill ${i?"pri":"ok"}">${i?e("全局","Global"):e("工作区","Workspace")}</span>
            ${L?`<span class="sms-meta">${L}</span>`:""}
          </div>
          <div class="sms-card-desc">${m(f.description||e("未填写触发说明（点击「编辑」补充）","No description yet"))}</div>
        </div>
        <div class="sms-card-acts">
          ${i?`
            <label class="ts-switch sms-sw" title="${e(f.enabled?"已启用":"已停用",f.enabled?"Enabled":"Disabled")}">
              <input type="checkbox" ${f.enabled?"checked":""} />
              <span class="ts-switch-track"></span>
            </label>
          `:`<span class="sms-meta">${e("随项目生效","Active")}</span>`}
          <button type="button" class="btn small act-edit">${e("编辑","Edit")}</button>
          ${i&&t.wsList.length?`<button type="button" class="btn small act-move" title="${e("转为工作区专属","Move to workspace")}">${e("转工作区","Move")}</button>`:""}
          <button type="button" class="btn small danger act-del">${e("删除","Delete")}</button>
        </div>
      `;const x=$.querySelector(".sms-sw input");x&&(x.onchange=async()=>{try{await d("agent_skill_set_enabled",{name:f.slug,on:x.checked}),r(x.checked?e(`已启用 ${f.slug}`,`Enabled ${f.slug}`):e(`已停用 ${f.slug}`,`Disabled ${f.slug}`)),await j()}catch(P){r(String(P),!0),x.checked=!x.checked}}),$.querySelector(".act-edit").onclick=()=>void O(f);const M=$.querySelector(".act-move");M&&(M.onclick=()=>void Z(f)),$.querySelector(".act-del").onclick=()=>void J(f),c.appendChild($)}}function se(s){const l=String(t.guidancePath||"").replace(/[\\/][^\\/]*$/,"");s.innerHTML=`
      <div class="sms-info-banner">
        <div>
          <strong>${e("全局指导（AGENTS.md）","Global guidance (AGENTS.md)")}</strong>
          <p>${e("每轮对话自动注入系统提示。","Injected into the system prompt on every turn.")}</p>
        </div>
        <button type="button" id="sk-guid-open" class="btn small" title="${m(t.guidancePath)}">${e("打开目录","Open folder")}</button>
      </div>
      <div class="sms-ed-card">
        <textarea id="sk-guid-body" rows="13" class="sms-codearea" placeholder="${e(`示例：
# 工作风格
- 先给结论，再给原因与步骤。
- 修改硬件或设备状态前先确认现状。`,`Example:
# Style
- Lead with the conclusion.
- Inspect device state before modifying it.`)}">${m(t.guidanceText)}</textarea>
        <div class="sms-ed-foot">
          ${l?`<span class="lb sms-path-clip" title="${m(t.guidancePath)}">${m(t.guidancePath)}</span>`:""}
          <span class="grow"></span>
          <button type="button" id="sk-guid-save" class="btn small primary">${e("保存指导","Save guidance")}</button>
        </div>
      </div>
    `,n("sk-guid-body").oninput=a=>{t.guidanceText=a.target.value},n("sk-guid-save").onclick=async()=>{try{const a=await d("agent_guidance_set",{text:n("sk-guid-body").value,workspace:!1});t.guidanceText=n("sk-guid-body").value,a?.path&&(t.guidancePath=a.path),r(e("全局指导已保存","Global guidance saved"))}catch(a){r(String(a),!0)}},n("sk-guid-open").onclick=async()=>{try{const a=await d("agent_guidance_get",{workspace:null}),u=String(a?.globalPath||"").replace(/[\\/][^\\/]*$/,"");u&&await d("open_folder",{path:u})}catch(a){r(String(a),!0)}}}function te(s){if(t.editingSlash){const a=t.editingSlash;s.innerHTML=`
        <div class="sms-ed-head">
          <button type="button" id="sl-ed-back" class="btn small">← ${e("返回列表","Back")}</button>
          <strong class="sms-ed-title">${a.isNew?e("新建斜杠指令","New slash command"):`${e("编辑指令","Edit command")} /${m(a.origName)}`}</strong>
        </div>
        <div class="sms-ed-card">
          <div class="sms-ed-grid">
            <label class="sms-field">
              <span>${e("指令名（无需写 /）","Command name (without /)")}</span>
              <input id="sl-ed-name" value="${m(a.name)}" placeholder="${e("例如 review 或 flash-check","e.g. review")}" ${a.isNew?"":"readonly"} />
            </label>
            <label class="sms-field">
              <span>${e("简短说明","Description")}</span>
              <input id="sl-ed-desc" value="${m(a.description)}" placeholder="${e("在 / 补全菜单里显示的用途说明","Shown in the / autocomplete menu")}" />
            </label>
          </div>
          <label class="sms-field">
            <span>${e("提示词模板（可用 {{args}} 接收指令后的参数）","Prompt template (use {{args}} for arguments)")}</span>
            <textarea id="sl-ed-body" rows="10" class="sms-codearea" placeholder="${e(`请检查以下内容并列出风险：
{{args}}`,`Review the following and list risks:
{{args}}`)}">${m(a.body)}</textarea>
          </label>
          <div class="sms-ed-foot">
            ${a.isNew?"":`<button type="button" id="sl-ed-del" class="btn small danger">${e("删除指令","Delete")}</button>`}
            <span class="grow"></span>
            <button type="button" id="sl-ed-cancel" class="btn small">${e("取消","Cancel")}</button>
            <button type="button" id="sl-ed-save" class="btn small primary">${e("保存指令","Save command")}</button>
          </div>
        </div>
      `,n("sl-ed-back").onclick=()=>{t.editingSlash=null,S()},n("sl-ed-cancel").onclick=()=>{t.editingSlash=null,S()},n("sl-ed-save").onclick=async()=>{const u=n("sl-ed-name").value.trim().replace(/^\/+/,""),c=n("sl-ed-desc").value.trim(),g=n("sl-ed-body").value;if(!u)return r(e("请填写指令名","Please enter a command name"),!0);try{await d("agent_slash_save",{name:u,description:c,body:g}),r(e(`已保存指令 /${u}`,`Saved /${u}`)),t.editingSlash=null,await A()}catch(p){r(String(p),!0)}},n("sl-ed-del")&&(n("sl-ed-del").onclick=async()=>{if(await b(e(`删除斜杠指令 /${a.origName}？`,`Delete slash command /${a.origName}?`),e("删除指令","Delete command"),!0))try{await d("agent_slash_delete",{name:a.origName}),r(e(`已删除 /${a.origName}`,`Deleted /${a.origName}`)),t.editingSlash=null,await A()}catch(c){r(String(c),!0)}});return}s.innerHTML=`
      <div class="sms-toolbar">
        <span class="lb">${e("在 Agent 输入框输入 / 即可快速触发自定义提示词模板","Type / in Agent composer to invoke custom prompt templates")}</span>
        <span class="grow"></span>
        <button type="button" id="sl-btn-new" class="btn small primary">＋ ${e("新建指令","New command")}</button>
        <button type="button" id="sl-btn-dir" class="btn small" title="${m(t.slashDir)}">${e("目录","Folder")}</button>
      </div>
      <div id="sl-cards" class="sms-list"></div>
      ${t.slashDir?`<div class="sms-foot-hint">${e("指令目录：","Commands dir: ")}<code>${m(t.slashDir)}</code></div>`:""}
    `,n("sl-btn-new").onclick=()=>{t.editingSlash={isNew:!0,origName:"",name:"",description:"",body:""},S(),setTimeout(()=>n("sl-ed-name")?.focus(),0)},n("sl-btn-dir").onclick=async()=>{try{const a=t.slashDir||await d("agent_slash_dir");a&&await d("open_folder",{path:a})}catch(a){r(String(a),!0)}};const l=n("sl-cards");if(!t.slashList.length){l.innerHTML=`
        <div class="sms-empty">
          <strong>${e("还没有自定义斜杠指令","No custom slash commands yet")}</strong>
          <p>${e("可以把常用的审查、排错或测试提示词保存成 /指令，正文里的 {{args}} 会自动替换为输入参数。","Save frequently used prompts as /commands. {{args}} is replaced with your arguments.")}</p>
          <div class="sms-empty-acts">
            <button type="button" class="btn small primary sl-empty-new">＋ ${e("新建第一条指令","Create first command")}</button>
          </div>
        </div>
      `,l.querySelector(".sl-empty-new").onclick=()=>n("sl-btn-new").click();return}for(const a of t.slashList){const u=document.createElement("div");u.className="sms-card",u.innerHTML=`
        <div class="sms-card-main">
          <div class="sms-card-top">
            <strong class="sms-card-name sms-mono">/${m(a.name)}</strong>
          </div>
          <div class="sms-card-desc">${m(a.description||(a.body||"").slice(0,90)||e("无说明","No description"))}</div>
        </div>
        <div class="sms-card-acts">
          <button type="button" class="btn small act-edit">${e("编辑","Edit")}</button>
          <button type="button" class="btn small danger act-del">${e("删除","Delete")}</button>
        </div>
      `,u.querySelector(".act-edit").onclick=()=>{t.editingSlash={isNew:!1,origName:a.name,name:a.name,description:a.description||"",body:a.body||""},S()},u.querySelector(".act-del").onclick=async()=>{if(await b(e(`删除斜杠指令 /${a.name}？`,`Delete slash command /${a.name}?`),e("删除指令","Delete command"),!0))try{await d("agent_slash_delete",{name:a.name}),r(e(`已删除 /${a.name}`,`Deleted /${a.name}`)),await A()}catch(g){r(String(g),!0)}},l.appendChild(u)}}function S(){const s=n("skills-studio-root");if(!s)return;t.mounted=!0;const l=(h()||[]).length+t.wsSkills.length;s.innerHTML=`
      <div class="sms-tabs" role="tablist">
        <button type="button" class="sms-tab ${t.tab==="skills"?"active":""}" data-sktab="skills">
          ${e("技能","Skills")} <span class="sms-tab-cnt">${l}</span>
        </button>
        <button type="button" class="sms-tab ${t.tab==="guidance"?"active":""}" data-sktab="guidance">
          ${e("全局指导","Guidance")}
        </button>
        <button type="button" class="sms-tab ${t.tab==="slash"?"active":""}" data-sktab="slash">
          ${e("斜杠指令","Slash commands")} <span class="sms-tab-cnt">${t.slashList.length}</span>
        </button>
      </div>
      <div id="sk-tab-body" class="sms-body"></div>
    `,s.querySelectorAll(".sms-tab").forEach(u=>{u.onclick=()=>{t.tab=u.dataset.sktab,t.editingSkill=null,t.editingSlash=null,S()}});const a=n("sk-tab-body");t.tab==="skills"?Q(a):t.tab==="guidance"?se(a):te(a)}const o={view:"list",editTab:"form",isNew:!0,form:{id:"",mode:"remote",url:"",command:"",args:"",env:"",enabled:!0},jsonText:"",pathHint:"",probeState:new Map,mounted:!1};async function G(){o.pathHint||(o.pathHint=await d("mcp_path_hint").catch(()=>"")),N()}function C(s,l="form"){if(o.view="edit",o.editTab=l,!s)o.isNew=!0,o.form={id:"",mode:"remote",url:"",command:"",args:"",env:"",enabled:!0},o.jsonText="";else{o.isNew=!1;const a=!!(s.command&&!s.url);o.form={id:s.id||"",mode:a?"local":"remote",url:s.url||"",command:s.command||"",args:le(s.args),env:re(a?s.env||{}:s.headers||{}),enabled:s.enabled!==!1},o.jsonText=JSON.stringify({mcpServers:{[s.id]:a?{command:s.command,args:s.args||[],...Object.keys(s.env||{}).length?{env:s.env}:{}}:{url:s.url,...Object.keys(s.headers||{}).length?{headers:s.headers}:{}}}},null,2)}N(),setTimeout(()=>{o.editTab==="json"?n("mp-json-input")?.focus():(n("mp-f-id")?.readOnly?n("mp-f-url")||n("mp-f-cmd"):n("mp-f-id"))?.focus()},0)}async function U(s){o.probeState.set(s,{status:"testing",summary:e("正在握手…","Connecting..."),tools:[],expanded:!0}),N();try{const l=await d("mcp_test",{id:s}),a=await d("mcp_tools",{id:s}).catch(()=>[]);o.probeState.set(s,{status:"ok",summary:String(l||e("连接成功","Connected")),tools:Array.isArray(a)?a:[],expanded:!0}),r(String(l||e(`MCP ${s} 连接成功`,`MCP ${s} connected`)))}catch(l){const a=String(l);o.probeState.set(s,{status:"err",summary:a,tools:[],expanded:!0}),r(a,!0)}N()}async function B(s){if(await b(e(`确认删除 MCP 服务「${s}」？`,`Delete MCP server "${s}"?`),e("删除 MCP 服务","Delete MCP server"),!0))try{await d("mcp_delete",{id:s}),o.probeState.delete(s),r(e(`已删除 MCP 服务 ${s}`,`Deleted MCP server ${s}`)),o.view==="edit"&&o.form.id===s&&(o.view="list"),await D(),N()}catch(a){r(String(a),!0)}}function I(){n("mp-f-id")&&(o.form.id=n("mp-f-id").value.trim());const s=document.querySelector('input[name="mp-f-mode"]:checked');s&&(o.form.mode=s.value==="local"?"local":"remote"),n("mp-f-url")&&(o.form.url=n("mp-f-url").value.trim()),n("mp-f-cmd")&&(o.form.command=n("mp-f-cmd").value.trim()),n("mp-f-args")&&(o.form.args=n("mp-f-args").value.trim()),n("mp-f-env")&&(o.form.env=n("mp-f-env").value)}async function ae(){I();const s=o.form;if(!s.id)return r(e("请填写服务 ID","Server ID is required"),!0);const l=s.mode==="local";if(l&&!s.command)return r(e("本地模式需要填写启动命令","Local stdio mode requires a command"),!0);if(!l&&!s.url)return r(e("远程模式需要填写 HTTP URL","Remote HTTP mode requires a URL"),!0);const a=(v()||[]).find(g=>g.id===s.id),u=ie(s.env),c={id:s.id,name:a?.name||s.id,command:l?s.command:"",args:l?Y(s.args):[],env:l?u:a?.env||{},url:l?void 0:s.url,headers:l?a?.headers||{}:u,enabled:a?!!a.enabled:!0};try{await d("mcp_save",{server:c}),r(e(`MCP 服务 ${s.id} 已保存`,`Saved MCP server ${s.id}`)),o.view="list",await D(),N()}catch(g){r(String(g),!0)}}function ne(s){const l=o.form,a=l.mode==="local",u=V.map((c,g)=>`<button type="button" class="btn small sms-tpl" data-tpl="${g}">${m(c.label)}</button>`).join("");if(s.innerHTML=`
      <div class="sms-ed-head">
        <button type="button" id="mp-ed-back" class="btn small">← ${e("返回列表","Back")}</button>
        <strong class="sms-ed-title">${o.isNew?e("添加 MCP 服务","Add MCP server"):`${e("编辑 MCP 服务","Edit MCP server")} · ${m(l.id)}`}</strong>
        <span class="grow"></span>
        <div class="seg sms-mode-seg">
          <label><input type="radio" name="mp-ed-tab" value="form" ${o.editTab==="form"?"checked":""} /> ${e("表单配置","Form")}</label>
          <label><input type="radio" name="mp-ed-tab" value="json" ${o.editTab==="json"?"checked":""} /> ${e("粘贴 JSON","Paste JSON")}</label>
        </div>
      </div>
      ${o.editTab==="form"?`
        <div class="sms-ed-card">
          ${o.isNew?`
            <div class="sms-tpl-row">
              <span class="lb">${e("快速模板","Templates")}</span>
              ${u}
            </div>
          `:""}
          <div class="sms-ed-grid">
            <label class="sms-field">
              <span>${e("服务 ID","Server ID")}</span>
              <input id="mp-f-id" value="${m(l.id)}" placeholder="filesystem / exa / github" ${o.isNew?"":"readonly"} />
            </label>
            <div class="sms-field">
              <span>${e("连接方式","Transport")}</span>
              <div class="seg sms-trans-seg">
                <label><input type="radio" name="mp-f-mode" value="remote" ${a?"":"checked"} /> ${e("远程 HTTP","Remote HTTP")}</label>
                <label><input type="radio" name="mp-f-mode" value="local" ${a?"checked":""} /> ${e("本地命令 (stdio)","Local stdio")}</label>
              </div>
            </div>
          </div>
          ${a?`
            <div class="sms-ed-grid">
              <label class="sms-field">
                <span>${e("启动命令","Command")}</span>
                <input id="mp-f-cmd" value="${m(l.command)}" placeholder="npx / uvx / node / server.exe" />
              </label>
              <label class="sms-field">
                <span>${e("启动参数（支持带引号路径）","Arguments (quoted paths supported)")}</span>
                <input id="mp-f-args" value="${m(l.args)}" placeholder='-y @modelcontextprotocol/server-filesystem "D:\\work"' />
              </label>
            </div>
          `:`
            <label class="sms-field">
              <span>${e("远程 Endpoint URL","Remote endpoint URL")}</span>
              <input id="mp-f-url" value="${m(l.url)}" placeholder="https://example.com/mcp" />
            </label>
          `}
          <label class="sms-field">
            <span>${a?e("环境变量（每行一个 KEY=VALUE）","Environment variables (KEY=VALUE per line)"):e("HTTP 请求头（每行一个 Header=Value）","HTTP headers (Header=Value per line)")}</span>
            <textarea id="mp-f-env" rows="4" class="sms-codearea" placeholder="${a?`GITHUB_TOKEN=...
NODE_ENV=production`:`Authorization=Bearer ...
X-API-Key=...`}">${m(l.env)}</textarea>
          </label>
          <div class="sms-ed-foot">
            ${o.isNew?"":`<button type="button" id="mp-ed-del" class="btn small danger">${e("删除","Delete")}</button>`}
            ${o.isNew?"":`<button type="button" id="mp-ed-test" class="btn small">${e("测试连接","Test")}</button>`}
            <span class="grow"></span>
            <button type="button" id="mp-ed-cancel" class="btn small">${e("取消","Cancel")}</button>
            <button type="button" id="mp-ed-save" class="btn small primary">${e("保存服务","Save server")}</button>
          </div>
        </div>
      `:`
        <div class="sms-ed-card">
          <div class="sms-json-hint">${e('直接粘贴标准 <code>{"mcpServers": {...}}</code> 或单个服务配置 JSON，支持一次批量导入多个服务。','Paste standard <code>{"mcpServers": {...}}</code> or single-server JSON. Supports batch importing multiple servers.')}</div>
          <textarea id="mp-json-input" rows="10" class="sms-codearea" placeholder='{
  "mcpServers": {
    "filesystem": {
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\\\work"]
    }
  }
}'>${m(o.jsonText)}</textarea>
          <div id="mp-json-preview" class="sms-json-preview"></div>
          <div class="sms-ed-foot">
            <span class="grow"></span>
            <button type="button" id="mp-ed-cancel" class="btn small">${e("取消","Cancel")}</button>
            <button type="button" id="mp-json-save" class="btn small primary" disabled>${e("导入并保存","Import & save")}</button>
          </div>
        </div>
      `}
    `,n("mp-ed-back").onclick=()=>{o.view="list",N()},n("mp-ed-cancel").onclick=()=>{o.view="list",N()},s.querySelectorAll('input[name="mp-ed-tab"]').forEach(c=>{c.onchange=()=>{o.editTab==="form"?I():n("mp-json-input")&&(o.jsonText=n("mp-json-input").value),o.editTab=c.value==="json"?"json":"form",N()}}),o.editTab==="form")s.querySelectorAll(".sms-tpl").forEach(c=>{c.onclick=()=>{const g=V[Number(c.dataset.tpl)];g&&(o.form={id:g.id,mode:g.mode,url:g.url,command:g.command,args:g.args,env:g.env,enabled:!0},N())}}),s.querySelectorAll('input[name="mp-f-mode"]').forEach(c=>{c.onchange=()=>{I(),N()}}),n("mp-ed-save").onclick=()=>void ae(),n("mp-ed-del")&&(n("mp-ed-del").onclick=()=>void B(l.id)),n("mp-ed-test")&&(n("mp-ed-test").onclick=()=>{o.view="list",U(l.id)});else{const c=()=>{const g=n("mp-json-input"),p=n("mp-json-preview"),w=n("mp-json-save");o.jsonText=g.value;const{servers:f,error:$}=z(o.jsonText);if(!o.jsonText.trim()){p.innerHTML=`<span class="lb">${e("等待粘贴 JSON…","Paste JSON above to preview...")}</span>`,w.disabled=!0,w.textContent=e("导入并保存","Import & save");return}if($){p.innerHTML=`<span class="sms-err-txt">${e("JSON 格式有误：","JSON error: ")}${m($)}</span>`,w.disabled=!0,w.textContent=e("导入并保存","Import & save");return}p.innerHTML=f.map(L=>`
          <div class="sms-json-item">
            <strong>${m(L.id)}</strong>
            <span class="sms-pill ${L.command?"ok":"pri"}">${L.command?"stdio":"HTTP"}</span>
            <code>${m(L.command?[L.command,...L.args].join(" "):L.url||"")}</code>
          </div>
        `).join(""),w.disabled=!1,w.textContent=`${e("导入并保存","Import & save")} (${f.length})`};n("mp-json-input").oninput=c,c(),n("mp-json-save").onclick=async()=>{const{servers:g,error:p}=z(n("mp-json-input").value);if(p||!g.length)return r(p||e("没有可导入的服务","No servers to import"),!0);try{for(const w of g)await d("mcp_save",{server:w});r(e(`已导入 ${g.length} 个 MCP 服务`,`Imported ${g.length} MCP server(s)`)),o.view="list",await D(),N()}catch(w){r(String(w),!0)}}}}function N(){const s=n("mcp-studio-root");if(!s)return;if(o.mounted=!0,o.view==="edit"){ne(s);return}const l=v()||[],a=String(T()||"").trim(),u=l.filter(p=>p.enabled).length,c=l.length>0;s.innerHTML=`
      <div class="sms-toolbar">
        <div class="sms-summary">
          <strong>${e("MCP 服务","MCP servers")}</strong>
          ${c?`<span class="sms-pill pri">${e(`已启用 ${u} / 共 ${l.length}`,`${u} / ${l.length} enabled`)}</span>`:""}
        </div>
        <span class="grow"></span>
        ${c?`<button type="button" id="mp-btn-add" class="btn small primary">＋ ${e("添加服务","Add server")}</button>`:""}
        ${c?`<button type="button" id="mp-btn-json" class="btn small">${e("导入 JSON","Import JSON")}</button>`:""}
        <button type="button" id="mp-btn-dir" class="btn small" title="${m(o.pathHint)}">${e("目录","Folder")}</button>
      </div>
      <div id="mp-cards" class="sms-list"></div>
      <div class="sms-foot-hint">
        ${e("启用中的服务工具会以 <code>mcp__&lt;id&gt;__&lt;tool&gt;</code> 提供给 Agent。","Enabled server tools are exposed as <code>mcp__&lt;id&gt;__&lt;tool&gt;</code>.")}
        ${o.pathHint?` ${e("配置文件：","Config: ")}<code>${m(o.pathHint)}</code>`:""}
      </div>
    `,n("mp-btn-add")&&(n("mp-btn-add").onclick=()=>C(null,"form")),n("mp-btn-json")&&(n("mp-btn-json").onclick=()=>C(null,"json")),n("mp-btn-dir").onclick=async()=>{try{const p=o.pathHint||await d("mcp_path_hint"),w=String(p||"").replace(/[\\/][^\\/]*$/,"");w&&await d("open_folder",{path:w})}catch(p){r(String(p),!0)}};const g=n("mp-cards");if(a&&!c){g.innerHTML=`
        <div class="sms-empty">
          <strong>${e("读取 MCP 服务失败","Failed to load MCP servers")}</strong>
          <p>${m(a)}</p>
          <div class="sms-empty-acts">
            <button type="button" class="btn small primary mp-empty-retry">${e("重试","Retry")}</button>
          </div>
        </div>
      `,g.querySelector(".mp-empty-retry").onclick=async()=>{await D(),await G()};return}if(!c){g.innerHTML=`
        <div class="sms-empty">
          <strong>${e("还没有配置 MCP 服务","No MCP servers configured")}</strong>
          <p>${e("支持远程 Streamable HTTP 和本地 stdio 命令，也可直接粘贴标准 mcpServers JSON 一键导入。","Supports remote Streamable HTTP and local stdio commands, plus one-click mcpServers JSON import.")}</p>
          <div class="sms-empty-acts">
            <button type="button" class="btn small primary mp-empty-add">＋ ${e("添加服务","Add server")}</button>
            <button type="button" class="btn small mp-empty-json">${e("粘贴 JSON 导入","Paste JSON")}</button>
          </div>
        </div>
      `,g.querySelector(".mp-empty-add").onclick=()=>C(null,"form"),g.querySelector(".mp-empty-json").onclick=()=>C(null,"json");return}for(const p of l){const w=!!(p.command&&!p.url),f=w?[p.command,...p.args||[]].join(" "):p.url||"",$=o.probeState.get(p.id),L=$?$.status:"idle",i=document.createElement("div");i.className="sms-card mcp-card"+(p.enabled?"":" off"),i.innerHTML=`
        <div class="sms-card-row">
          <div class="sms-card-main">
            <div class="sms-card-top">
              <span class="mcp-dot ${L}" title="${m($?.summary||e("未测试","Not tested"))}"></span>
              <strong class="sms-card-name">${m(p.id)}</strong>
              <span class="sms-pill ${w?"ok":"pri"}">${w?"stdio":"HTTP"}</span>
              ${$?.status==="ok"?`<span class="sms-meta ok">${$.tools.length} ${e("个工具","tools")}</span>`:""}
              ${$?.status==="testing"?`<span class="sms-meta">${e("测试中…","Testing...")}</span>`:""}
              ${$?.status==="err"?`<span class="sms-meta err">${e("连接失败","Failed")}</span>`:""}
            </div>
            <div class="sms-card-desc sms-mono" title="${m(f)}">${m(f||"—")}</div>
          </div>
          <div class="sms-card-acts">
            <label class="ts-switch sms-sw" title="${e(p.enabled?"已启用":"已停用",p.enabled?"Enabled":"Disabled")}">
              <input type="checkbox" ${p.enabled?"checked":""} />
              <span class="ts-switch-track"></span>
            </label>
            <button type="button" class="btn small act-test" ${$?.status==="testing"?"disabled":""}>${e("测试","Test")}</button>
            <button type="button" class="btn small act-edit">${e("编辑","Edit")}</button>
            <button type="button" class="btn small danger act-del">${e("删除","Delete")}</button>
          </div>
        </div>
        ${$&&$.expanded?`
          <div class="mcp-probe ${$.status}">
            <div class="mcp-probe-head">
              <span>${m($.summary)}</span>
              <button type="button" class="mcp-probe-close" title="${e("收起","Hide")}">×</button>
            </div>
            ${$.tools?.length?`
              <div class="mcp-tools-list">
                ${$.tools.map(P=>`<span class="mcp-tool-chip" title="${m(P.description||"")}">mcp__${m(p.id)}__${m(P.name||"")}</span>`).join("")}
              </div>
            `:""}
          </div>
        `:""}
      `;const x=i.querySelector(".sms-sw input");x.onchange=async()=>{try{await d("mcp_save",{server:{...p,enabled:x.checked}}),r(x.checked?e(`已启用 ${p.id}`,`Enabled ${p.id}`):e(`已停用 ${p.id}`,`Disabled ${p.id}`)),await D()}catch(P){r(String(P),!0),x.checked=!x.checked}},i.querySelector(".act-test").onclick=()=>void U(p.id),i.querySelector(".act-edit").onclick=()=>C(p,"form"),i.querySelector(".act-del").onclick=()=>void B(p.id);const M=i.querySelector(".mcp-probe-close");M&&(M.onclick=()=>{$.expanded=!1,N()}),g.appendChild(i)}}return{mountSkills(){S(),A()},mountMcp(){N(),G()},refreshAll(){t.mounted&&S(),o.mounted&&N()},onSkillsUpdated(){t.mounted&&!t.editingSkill&&!t.editingSlash&&S()},onMcpsUpdated(){o.mounted&&o.view==="list"&&N()}}}export{F as composeSkillMarkdown,ce as createSkillsMcpStudio,le as joinCmdArgs,z as parseMcpImportJson,R as parseSkillMarkdown,Y as splitCmdArgs};
