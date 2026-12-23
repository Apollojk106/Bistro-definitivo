import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const PROJECT_PATH = "C:\\Users\\Apollo\\Desktop\\sites\\meus-sites\\projects\\Bistro-definitivo";
const OUTPUT_FILE = path.join(PROJECT_PATH, 'resultados-analise.json');

const results = {
  timestamp: new Date().toISOString(),
  semgrep: null,
  npmAudit: null,
  zap: null,
  errors: []
};

console.log("--- Iniciando Semgrep ---");
// Adiciona caminho do pip user scripts ao Path para esta execução
const env = { ...process.env };
const pipPath = path.join(env.APPDATA, 'Python', 'Python311', 'Scripts');
if (!env.Path.includes(pipPath)) env.Path += ';' + pipPath;

try {
    const semgrepOut = execSync('semgrep --config auto --json .', { 
        cwd: PROJECT_PATH, 
        env,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024 
    });
    results.semgrep = JSON.parse(semgrepOut);
} catch (error) {
    if (error.stdout) {
        try {
            results.semgrep = JSON.parse(error.stdout);
        } catch (e) {
            results.errors.push({ tool: 'semgrep', error: 'Falha ao parsear JSON', raw: error.stdout.slice(0, 500) });
        }
    } else {
        results.errors.push({ tool: 'semgrep', error: error.message });
    }
}

console.log("--- Iniciando npm audit ---");
try {
    const auditOut = execSync('npm audit --json', { cwd: PROJECT_PATH, encoding: 'utf8' });
    results.npmAudit = JSON.parse(auditOut);
} catch (error) {
    if (error.stdout) {
        try {
            results.npmAudit = JSON.parse(error.stdout);
        } catch (e) {
            results.errors.push({ tool: 'npm audit', error: 'Falha ao parsear JSON' });
        }
    } else {
        results.errors.push({ tool: 'npm audit', error: error.message });
    }
}

console.log("--- Verificando Servidor para ZAP ---");
// O ZAP local não será executado automaticamente se não houver o binário,
// mas deixamos o placeholder para o relatório indicar a falha.
results.zap = { status: "skipped", reason: "ZAP local indisponível ou Java 8 incompatível" };

fs.writeFileSync(OUTPUT_FILE, JSON.stringify(results, null, 2));
console.log(`Análise concluída. Resultados salvos em: ${OUTPUT_FILE}`);
