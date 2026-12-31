Feature: The desktop app
  The desktop app is a window of its own for the web client, on Linux and on
  macOS. What it shows comes from the daemon at the address the user gave it, so
  the user signs in and works there as in a browser. The app adds what a browser
  tab can't do: it stays within reach when its window is closed.

  Rule: The app has to be told once where the daemon is

    Scenario: The first start of the app
      When the user starts the desktop app for the first time
      Then it asks for the address of the daemon, and then shows the sign-in page
      And from the next start on it opens Shore at once, still signed in

    Scenario Outline: Parts of the address can be left out
      When the user enters "<typed>" as the daemon's address
      Then the app opens "<address>"

      Examples:
        | typed                       | address                     |
        | my-computer                 | http://my-computer:7340     |
        | my-computer:8080            | http://my-computer:8080     |
        | https://my-computer.example | https://my-computer.example |

    Scenario Outline: An address that can't be used
      When the user enters <typed> as the daemon's address
      Then the user is told that <reason>, and can correct it

      Examples:
        | typed                                 | reason                                     |
        | nothing                               | an address is needed                       |
        | "ftp://my-computer"                   | it has to be an http or https address      |
        | "http://user:secret@my-computer:7340" | a username or password can't be part of it |

    Scenario: The user changes to another daemon
      Given the app shows Shore from one address
      When the user chooses Change Server Address in the menu and enters another address
      Then the app shows the Shore at that address, now and at the next start

    Scenario: A daemon on another machine without HTTPS
      When the user enters an http address of another machine
      Then the app restarts by itself and opens that address
      And notifications work there, though a browser would not allow them without HTTPS

  Rule: The app says why Shore doesn't open, and tries again where that can help

    Scenario Outline: What the user is told when Shore doesn't open
      When the app tries to open Shore and <problem>
      Then the user is told that <reason>
      And the app <next>

      Examples:
        | problem                             | reason                       | next                  |
        | nothing listens at that port        | the connection was refused   | tries again by itself |
        | the name of the machine isn't known | the server was not found     | tries again by itself |
        | what answers is not a web server    | that is not a Shore server   | tries again by itself |
        | the daemon is still starting        | Shore is starting up         | tries again by itself |
        | the certificate isn't trusted       | the secure connection failed | waits for the user    |

    Scenario: How often the app tries again
      Given the daemon can't be reached
      When the user leaves the app alone
      Then it tries again after 5 seconds, then after 10, after 20, and after that every 30 seconds
      And the user can also try at once or change the address

    Scenario: The address leads to another one
      When the address that the user entered redirects to another one
      Then the app does not follow it
      And the user is told where it leads, and is offered to use that address

  Rule: Shore stays within reach when its window is closed

    Scenario: The window is closed on Linux
      Given the app runs on Linux and Close to Tray is on, as it is at first
      When the user closes the window
      Then Shore stays in the system tray
      And a click on its icon there brings the window back

    Scenario: Closing the window ends the app when the user wants that
      Given the app runs on Linux and Close to Tray is off
      When the user closes the window
      Then the app quits

    Scenario: The window is closed on macOS
      Given the app runs on macOS
      When the user closes the window
      Then Shore stays in the Dock, which brings the window back

    Scenario: The app is started a second time
      Given the app is running with its window closed
      When the user starts the app again
      Then its window comes back, and there is still only one

    Scenario: The window opens as it was left
      Given the user has changed the size and the zoom of the window
      When the user quits the app and starts it again
      Then the window has that size and that zoom

    Scenario: Unread replies show on the icon
      Given the window is closed
      When a reply arrives that the user has not read
      Then the icon in the tray shows that there is something unread
      And on macOS the Dock shows how many replies are unread

    Scenario: A click on a notification brings the window back
      Given the app runs on Linux with its window closed
      And the user has been notified of a reply in "Roof"
      When the user clicks the notification
      Then the window is back, with "Roof" open

  Rule: The window shows nothing but Shore

    Scenario Outline: A link in a reply opens outside the app
      When the user follows a link to <target>
      Then <what>
      And the window still shows Shore

      Examples:
        | target         | what                                   |
        | a web page     | the page opens in the system's browser |
        | a mail address | it opens in the system's mail program  |

    Scenario: Only web pages and mail addresses leave the app
      When the page in the window tries to open a file of the computer
      Then nothing opens

  Rule: The app offers what fits what the user right-clicks

    Scenario Outline: The menu of a right click
      When the user right-clicks <what>
      Then the menu offers <choices>

      Examples:
        | what                          | choices                                                     |
        | a misspelt word in a text box | up to five spellings, and to add the word to the dictionary |
        | a link to a web page          | to open it in the browser, or to copy its address           |
        | a picture                     | to copy it or to save it                                    |
        | words selected in a reply     | to copy them, or to quote them in the message box           |

  Rule: The user says which app opens the message box

    Scenario: Ctrl+G asks for an app
      Given the user has written something in the message box
      When the user presses Ctrl+G
      Then the computer's own dialog asks which app to open it in
      And what is in the message box opens in the app that the user chooses
      And the next Ctrl+G asks again

    Scenario: The user cancels the choice
      Given the user has pressed Ctrl+G
      When the user cancels the dialog
      Then no app opens, and the message box stays as it is

    Scenario: The computer has no such dialog
      Given the user's desktop on Linux has no dialog to choose an app with
      When the user presses Ctrl+G
      Then what is in the message box opens in the usual app for text

    Scenario: The chosen app can't be started
      Given the user has pressed Ctrl+G
      When the user chooses an app that fails to start
      Then the user is told so

  Rule: What the user writes in their text editor stays private

    Scenario: The file that the text editor works on
      Given the user has opened the message box in their text editor with Ctrl+G
      When the user quits the app
      Then the file that the editor had open is removed
      And until then no other user of the computer can read it
