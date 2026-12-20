<?php
declare(strict_types=1);
// Require once from tests/Pest.php. Uses the installed Pest mutate event API.
// Writes only after FinishMutationSuite; interrupted runs produce no report.
if (!class_exists(\Pest\Mutate\Event\Facade::class)) {
    throw new RuntimeException('Install a compatible pestphp/pest-plugin-mutate before enabling this reporter.');
}
\Pest\Mutate\Event\Facade::instance()->registerSubscriber(new class implements \Pest\Mutate\Event\Events\TestSuite\FinishMutationSuiteSubscriber {
    public function notify(\Pest\Mutate\Event\Events\TestSuite\FinishMutationSuite $event): void {
        $destination = getenv('TESTIMPRINT_MUTATION_REPORT');
        if (!$destination) return;
        $files = [];
        foreach ($event->mutationSuite->repository->all() as $file => $collection) {
            $relative = str_replace('\\', '/', str_replace(getcwd().DIRECTORY_SEPARATOR, '', $file));
            $mutants = [];
            foreach ($collection->tests() as $test) {
                $status = match ($test->result()->value) { 'tested' => 'Killed', 'untested' => 'Survived', 'uncovered' => 'NoCoverage', 'timeout' => 'Timeout', default => 'Pending' };
                $mutants[] = ['id' => $test->getId(), 'mutatorName' => $test->mutation->mutator, 'location' => ['start' => ['line' => $test->mutation->startLine, 'column' => 0], 'end' => ['line' => $test->mutation->endLine, 'column' => 0]], 'status' => $status];
            }
            $files[$relative] = ['language' => 'php', 'source' => '', 'mutants' => $mutants];
        }
        $json = json_encode(['schemaVersion' => '1', 'thresholds' => ['high' => 80, 'low' => 60], 'files' => (object) $files], JSON_THROW_ON_ERROR);
        if (strlen($json) > 5 * 1024 * 1024) throw new RuntimeException('Mutation report exceeds the platform limit.');
        file_put_contents($destination, $json, LOCK_EX);
        chmod($destination, 0600);
    }
});
