import { writeKindFiles } from './kinds.ts';
import { writeCoreRules } from './prompt-core.ts';
import { writeSkill } from './skill.ts';

writeSkill();
writeKindFiles();
writeCoreRules();
