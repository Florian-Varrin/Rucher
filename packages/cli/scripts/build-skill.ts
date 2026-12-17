import { copyPlugin } from './copy-plugin.ts';
import { writeGeneratedDefinitions, writeKindFiles } from './kinds.ts';
import { writeCoreRules } from './prompt-core.ts';
import { writeSkill } from './skill.ts';

writeSkill();
writeKindFiles();
writeGeneratedDefinitions();
writeCoreRules();
copyPlugin();
