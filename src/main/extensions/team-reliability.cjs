'use strict';
// Lost in-memory review state is not evidence of acceptance. Keep the durable
// submission intact; the caller must re-establish review before retrying.
function missingReview(task) {
  return { success: false, code: 'TEAM_REVIEW_STATE_MISSING',
    error: task?.submissionStatus === 'review_pending'
      ? '评审运行状态缺失，提交仍待评审。请由负责人恢复评审，不能按通过处理。'
      : '当前没有对应的待处理评审，请重新读取任务状态。' };
}
function assertTeamDeliverable(ctx, instance) {
  const tasks = ctx.taskList.getTasks(instance.id);
  const work = tasks.filter(task => task.type !== 'goal');
  const done = new Set(['completed', 'accepted', 'merged_to_integration', 'landed_to_target']);
  const blockers = work.filter(task => !done.has(task.status) || ['review_pending', 'changes_requested'].includes(task.submissionStatus));
  if (instance.integrationStatus === 'corrupted' || blockers.length) {
    throw Object.assign(new Error(`团队尚未验收：${blockers.length} 项任务未完成或待评审。请处理后确认交付；若只想停止，请使用“停止团队”。`), { code: 'TEAM_DELIVERY_BLOCKED' });
  }
}
module.exports = { missingReview, assertTeamDeliverable };
