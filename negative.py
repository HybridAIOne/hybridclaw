"""Run at the repo root. Only modifies disposable copies."""
from pathlib import Path
import tempfile, subprocess, shutil

def check(label, cwd, args, expected=None):
    run = subprocess.run(args,cwd=cwd,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
    if expected:
        assert run.returncode != 0 and expected in run.stdout, run.stdout
        print('REJECT',label,flush=True)
    else:
        assert run.returncode == 0,run.stdout
        print('PASS',label,flush=True)

with tempfile.TemporaryDirectory(dir='.',prefix='guide-probe-') as name:
    root = Path(name)
    for path in ['templates','src','package.json','biome.json','CLAUDE.md','AGENTS.md',
                 'scripts/check-engineering-guide.py','tests/test-utils.ts','tests/helpers',
                 'tests/gateway-service.agent-markdown-defaults.test.ts','tests/trace-judge-workflow.test.ts',
                 '.github/workflows/ci.yml','docs/content/developer-guide/eval-harness.md','vitest.config.ts']:
        dest = root/path
        dest.parent.mkdir(parents=True,exist_ok=True)
        if Path(path).is_dir():
            shutil.copytree(path,dest)
        else:
            shutil.copy(path,dest)
    subprocess.run(['git','init','-q'],cwd=root,check=True)
    index=subprocess.check_output(['git','ls-files','-s','-z'])
    subprocess.run(['git','update-index','-z','--index-info'],cwd=root,input=index,check=True)
    script = ['python3','scripts/check-engineering-guide.py']
    vitest = [str(Path('node_modules/.bin/vitest').absolute()),'run','--configLoader','runner','--project','unit']
    workflow = vitest+['tests/trace-judge-workflow.test.ts']
    inventory = vitest+['tests/gateway-service.agent-markdown-defaults.test.ts','-t','accounts for every shipped','--hookTimeout=60000']
    check('guide control',root,script)
    def mutate(label,cmd,path,old,new,needle):
        file=root/path
        data=file.read_text()
        assert old in data
        file.write_text(data.replace(old,new,1))
        try:
            check(label,root,cmd,needle)
        finally:
            file.write_text(data)
    for path in ['AGENTS.md','templates/README.md']:
        mutate(path+' stale owner',script,path,'src/workspace-templates.ts','src/workspace.ts','reference WORKSPACE_BOOTSTRAP_FILES')
    mutate('lost shim',script,'CLAUDE.md','@AGENTS.md','AGENTS.md','missing @AGENTS.md')
    for cmd in ['check','format']:
        old = 'biome check '+('--write ' if cmd=='format' else '')+'.'
        mutate(cmd+' scope',script,'AGENTS.md',old,old[:-1]+'src','should show')
    mutate('missing literal',script,'AGENTS.md','src/workspace.ts','src/missing.ts','missing repository path')
    mutate('lost declaration',script,'src/workspace-templates.ts','export const WORKSPACE_BOOTSTRAP_FILES','const WORKSPACE_BOOTSTRAP_FILES','reference WORKSPACE_BOOTSTRAP_FILES')
    check('workflow control',root,workflow)
    ci='.github/workflows/ci.yml'
    mutate('wrong live predicate',workflow,ci,"'true' && env.HAS_HYBRIDAI_CHATBOT_ID","'true' || env.HAS_HYBRIDAI_CHATBOT_ID","AssertionError")
    mutate('main requires secrets',workflow,ci,'echo "Skipping','exit 1 # "Skipping','AssertionError')
    mutate('wrongly documented skip',workflow,'docs/content/developer-guide/eval-harness.md','to ' + chr(96)+'main'+chr(96)+' | Skip','to '+chr(96)+'main'+chr(96)+' | Fail','AssertionError')
    check('inventory control',root,inventory)
    owner='src/workspace-templates.ts'
    for label, replacement in [('unlisted template',''),('missing file',"'SOUL.md', 'MISSING.md',"),('duplicate',"'SOUL.md', 'SOUL.md',"),('nonbootstrap file seeded',"'SOUL.md', 'TASK_IDEAS.md',")]:
        mutate(label,inventory,owner,"'SOUL.md',",replacement,'AssertionError')
