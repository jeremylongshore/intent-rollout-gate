# Run the release workflow's namespace checks against controlled DNS and CAA results.
require 'fileutils'
require 'minitest/autorun'
require 'open3'
require 'tmpdir'
require 'yaml'

class ReleaseBoundariesTest < Minitest::Test
  JOBS = YAML.safe_load_file(File.expand_path('../.github/workflows/release.yml', __dir__)).fetch('jobs')

  def test_publication_follows_signed_evidence
    assert_equal "github.event_name == 'push'", JOBS.fetch('release').fetch('if')
    assert_includes JOBS.fetch('release').fetch('needs'), 'emit-evidence'
    assert_equal "github.event_name == 'push'", JOBS.fetch('emit-evidence').fetch('if')
    assert_includes JOBS.fetch('emit-evidence').fetch('needs'), 'namespace-preflight'
    assert_equal 'read', JOBS.fetch('emit-evidence').fetch('permissions').fetch('contents')
    publish = JOBS.fetch('release').fetch('steps').map { |s| s.fetch('run', '') }.join
    assert_operator publish.index('gh release create'), :<, publish.index('git push --force-with-lease')
  end

  def test_dist_resigning_cannot_publish_or_move_aliases
    sign = JOBS.fetch('sign')
    assert_equal "github.event_name == 'workflow_dispatch' && !inputs.dry-run", sign.fetch('if')
    assert_includes sign.fetch('needs'), 'namespace-preflight'
    commands = sign.fetch('steps').map { |s| s.fetch('run', '') }.join
    assert_operator commands.index('gh release view'), :<, commands.index('cosign sign-blob')
    refute_match(/gh release create|git push/, commands)
    dry = JOBS.fetch('sign-dry-run')
    assert_equal({}, dry.fetch('permissions'))
    assert_equal "github.event_name == 'workflow_dispatch' && inputs.dry-run", dry.fetch('if')
    assert_includes dry.fetch('needs'), 'namespace-preflight'
    offline = dry.fetch('steps').map { |s| s.fetch('run', '') }.join
    assert_includes offline, '--key cosign.key --tlog-upload=false'
    assert_includes offline, 'cosign verify-blob --offline'
  end

  def test_wrong_dashboard_kernel_stops_before_emission
    Dir.mktmpdir do |dir|
      check = File.join(dir, 'check-dashboard-kernel.mjs')
      FileUtils.cp(File.join(__dir__, 'check-dashboard-kernel.mjs'), check)
      kernel = File.join(dir, 'node_modules', '@intentsolutions', 'core')
      FileUtils.mkdir_p(kernel)
      File.write(File.join(kernel, 'package.json'), '{"version":"0.11.1"}')
      output, status = Open3.capture2e('node', check)
      refute status.success?
      assert_includes output, 'Dashboard release evidence requires kernel 0.10.0'
    end
  end

  def test_namespace_requires_both_results
    step = JOBS.fetch('namespace-preflight').fetch('steps').fetch(0)
    host = step.fetch('env').fetch('PREDICATE_URI_HOST')
    assert_equal 'evals.intentsolutions.io', host
    Dir.mktmpdir do |dir|
      # Replace only package installation. The tested shell body must invoke both
      # published scripts in order, forward the governed host and reject a failure.
      npm = File.join(dir, 'npm')
      File.write(npm, <<~'SH')
        #!/usr/bin/env bash
        set -eu
        while [[ "$1" != --prefix ]]; do shift; done
        target="$2/node_modules/@intentsolutions/audit-harness/scripts"
        mkdir -p "$target"
        for check in dnssec caa; do
          cp "$TEST_RUNNER" "$target/$check-check.sh"
        done
      SH
      File.chmod(0o700, npm)
      runner = File.join(dir, 'probe')
      File.write(runner, <<~'SH')
        check=$(basename "$0" -check.sh)
        echo "$check $1" >>"$TRACE"
        test "$check" != "$FAIL_CHECK"
      SH
      [['none', %w[dnssec caa], true], ['dnssec', %w[dnssec], false], ['caa', %w[dnssec caa], false]].each do |failure, checks, ok|
        trace = File.join(dir, "trace-#{failure}")
        env = {'PATH' => "#{dir}:#{ENV.fetch('PATH')}", 'TEST_RUNNER' => runner,
               'FAIL_CHECK' => failure, 'TRACE' => trace, 'PREDICATE_URI_HOST' => host, 'TMPDIR' => dir}
        _, status = Open3.capture2e(env, 'bash', '-c', step.fetch('run'))
        assert_equal ok, status.success?
        assert_equal checks.map { |name| "#{name} #{host}" }, File.readlines(trace, chomp: true)
      end
    end
  end
end
