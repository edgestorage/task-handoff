export const methods = {
  async "workspace.read"(input, context) {
    return {
      path: input.path,
      content: await context.fs.readFile(input.path),
    };
  },
};
