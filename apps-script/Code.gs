function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('PALS | Live Virtual Office')
    .addMetaTag('viewport','width=device-width, initial-scale=1');
}
